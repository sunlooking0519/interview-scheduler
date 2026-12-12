begin;
set local lock_timeout='5s';
create table if not exists scheduler.proposal_recipients(
 kind text not null check(kind in ('school','sales')),
 source_id uuid not null,
 organization_id uuid not null,
 contact text,
 email text not null,
 revision uuid not null unique default gen_random_uuid(),
 state text not null default 'pending' check(state in ('pending','approved','rejected')),
 reviewer uuid, reviewed_at timestamptz,
 primary key(kind,source_id)
);
create table if not exists scheduler.proposal_reviews(
 revision uuid primary key, kind text not null, source_id uuid not null,
 organization_id uuid not null, contact text, email text not null,
 decision text not null, reviewer uuid not null, reviewed_at timestamptz not null
);
alter table scheduler.proposal_recipients enable row level security;
alter table scheduler.proposal_reviews enable row level security;
revoke all on scheduler.proposal_recipients,scheduler.proposal_reviews from public,anon,authenticated;

-- Replace the revision even when an old address is subsequently restored.
create or replace function scheduler.refresh_proposal_recipient() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 k text := case when tg_table_name='schools' then 'school' else 'sales' end;
 org uuid; person text; address text;
begin
 if tg_op <> 'INSERT' then
   delete from scheduler.proposal_recipients where kind=k and source_id=old.id;
 end if;
 if tg_op='DELETE' then return old; end if;
 if k='school' then
   org:=new.id; person:=new.contact_name; address:=new.contact_email;
 else
   org:=new.organization_id; person:=new.name; address:=new.email;
 end if;
 if btrim(address)<>'' then
   insert into scheduler.proposal_recipients(kind,source_id,organization_id,contact,email)
   values(k,new.id,org,person,btrim(address));
 end if;
 return new;
end $$;
drop trigger if exists proposal_source on scheduler.schools;
create trigger proposal_source after insert or delete on scheduler.schools
for each row execute function scheduler.refresh_proposal_recipient();
drop trigger if exists proposal_source_edit on scheduler.schools;
create trigger proposal_source_edit after update on scheduler.schools for each row
when ((old.id,old.contact_name,old.contact_email,old.name) is distinct from
      (new.id,new.contact_name,new.contact_email,new.name))
execute function scheduler.refresh_proposal_recipient();
drop trigger if exists proposal_source on scheduler.sales_contacts;
create trigger proposal_source after insert or delete on scheduler.sales_contacts
for each row execute function scheduler.refresh_proposal_recipient();
drop trigger if exists proposal_source_edit on scheduler.sales_contacts;
create trigger proposal_source_edit after update on scheduler.sales_contacts for each row
when ((old.id,old.organization_id,old.name,old.email) is distinct from
      (new.id,new.organization_id,new.name,new.email))
execute function scheduler.refresh_proposal_recipient();

create or replace function scheduler.reset_org_recipients() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update scheduler.proposal_recipients set state='pending',revision=gen_random_uuid(),reviewer=null,reviewed_at=null
 where kind='sales' and organization_id=new.id;
 return new;
end $$;
drop trigger if exists proposal_org_edit on scheduler.sales_organizations;
create trigger proposal_org_edit after update on scheduler.sales_organizations for each row
when (old.name is distinct from new.name) execute function scheduler.reset_org_recipients();

insert into scheduler.proposal_recipients(kind,source_id,organization_id,contact,email)
select 'school',id,id,contact_name,btrim(contact_email) from scheduler.schools where btrim(contact_email)<>''
union all select 'sales',id,organization_id,name,btrim(email) from scheduler.sales_contacts where btrim(email)<>''
on conflict(kind,source_id) do nothing;

create or replace function scheduler.recipient_block(address text) returns text
language sql stable security definer set search_path='' as $$
 select case when length(address)>254 or length(split_part(address,'@',1))>64
   or address !~ '^[A-Za-z0-9_%+-]+([.][A-Za-z0-9_%+-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*[.][a-zA-Z]{2,63}$'
   then 'invalid'
   when lower(address)='raccoon08@naver.com' or exists(select from auth.users u where lower(u.email)=lower(address))
   then 'internal' end
$$;
revoke all on function scheduler.recipient_block(text) from public,anon,authenticated;

create or replace function scheduler.list_proposal_recipients()
returns table(revision uuid,kind text,organization_id uuid,organization text,contact text,email text,state text,blocked text,reviewed_at timestamptz,reviewer text)
language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
 return query select r.revision,r.kind,r.organization_id,coalesce(s.name,o.name)::text,r.contact,r.email,r.state,
 scheduler.recipient_block(r.email),r.reviewed_at,coalesce(u.raw_user_meta_data->>'full_name',u.email)::text
 from scheduler.proposal_recipients r
 left join scheduler.schools s on r.kind='school' and s.id=r.organization_id
 left join scheduler.sales_organizations o on r.kind='sales' and o.id=r.organization_id
 left join auth.users u on u.id=r.reviewer;
end $$;

create or replace function scheduler.review_proposal_recipient(p_revision uuid,p_decision text)
returns void language plpgsql security definer set search_path='' as $$
declare r scheduler.proposal_recipients%rowtype;
begin
 if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
 select * into strict r from scheduler.proposal_recipients where revision=p_revision for update;
 if p_decision is null or p_decision not in ('approved','rejected','pending') or p_decision=r.state
   or (p_decision='approved' and scheduler.recipient_block(r.email) is not null)
 then raise invalid_parameter_value; end if;
 insert into scheduler.proposal_reviews values(r.revision,r.kind,r.source_id,r.organization_id,r.contact,r.email,p_decision,auth.uid(),now());
 update scheduler.proposal_recipients set state=p_decision,reviewer=auth.uid(),reviewed_at=now(),revision=gen_random_uuid()
 where revision=p_revision;
end $$;
revoke all on function scheduler.review_proposal_recipient(uuid,text),scheduler.list_proposal_recipients() from public,anon;
grant execute on function scheduler.review_proposal_recipient(uuid,text),scheduler.list_proposal_recipients() to authenticated;
notify pgrst,'reload schema';
commit;
