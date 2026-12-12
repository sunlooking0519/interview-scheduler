begin;
set local lock_timeout='5s';
alter table scheduler.proposal_dispatches
 add column if not exists finished_at timestamptz,
 add column if not exists organization_name text,
 add column if not exists actor_name text,
 add column if not exists contact_name text,
 add column if not exists contact_id uuid,
 add column if not exists activity_id uuid;
create index if not exists dispatch_org_time on scheduler.proposal_dispatches(kind,organization_id,started_at desc);

create or replace function scheduler.dispatch_snapshot() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 select coalesce(nullif(raw_user_meta_data->>'full_name',''),'이름 미등록') into new.actor_name
 from auth.users where id=new.actor;
 select contact,source_id into new.contact_name,new.contact_id from scheduler.proposal_recipients
 where revision=new.revision and kind=new.kind and organization_id=new.organization_id;
 new.organization_name:=case new.kind when 'school' then
 (select name from scheduler.schools where id=new.organization_id)
 else (select name from scheduler.sales_organizations where id=new.organization_id) end;
 return new;
end $$;
drop trigger if exists dispatch_snapshot on scheduler.proposal_dispatches;
create trigger dispatch_snapshot before insert on scheduler.proposal_dispatches
for each row execute function scheduler.dispatch_snapshot();

create or replace function scheduler.record_dispatch_activity(d scheduler.proposal_dispatches)
returns uuid language plpgsql security definer set search_path='' as $$
declare
 stamp timestamptz:=coalesce(d.finished_at,d.started_at);
 day_kst date:=(stamp at time zone 'Asia/Seoul')::date;
 summary_text text:='제안서 메일 발송 · '||d.title||' · '||d.email;
 logged uuid;
begin
 if d.status<>'accepted' or d.activity_id is not null then raise invalid_parameter_value; end if;
 if d.kind='school' then
   insert into scheduler.school_contact_history(school_id,recorded_by,contact_date,update_date,
     contact_name,contact_email,contact_phone,contact_method,proposal_status,reaction,new_note,change_summary,created_at)
   select s.id,d.actor,day_kst,day_kst,d.contact_name,d.email,s.contact_phone,'email','submitted',
     s.reaction,summary_text,'제안서 제출 완료',stamp from scheduler.schools s where s.id=d.organization_id
   returning id into strict logged;
   update scheduler.schools set proposal_status='submitted',contact_method='email',contact_date=day_kst,
     management_updated_on=day_kst,updated_at=now()
   where id=d.organization_id and (contact_date is null or contact_date<=day_kst)
     and not exists(select from scheduler.school_contact_history h where h.school_id=d.organization_id
       and h.created_at>stamp and h.deleted_at is null);
 elsif d.kind='sales' then
   insert into scheduler.sales_activities(organization_id,contact_id,created_by,activity_type,summary,
      contact_method,proposal_status,occurred_at,management_updated_on,created_at)
   values(d.organization_id,(select id from scheduler.sales_contacts where id=d.contact_id and organization_id=d.organization_id),
     d.actor,'proposal',summary_text,'email','submitted',stamp,day_kst,stamp)
   returning id into logged;
   update scheduler.sales_organizations set last_contact_at=stamp where id=d.organization_id
    and (last_contact_at is null or last_contact_at<stamp);
 else raise invalid_parameter_value;
 end if;
 return logged;
end $$;
revoke all on function scheduler.record_dispatch_activity(scheduler.proposal_dispatches) from public,anon,authenticated;

create or replace function scheduler.finish_proposal_dispatch() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if old.status=new.status then return new; end if;
 if old.status<>'sending' then raise invalid_parameter_value; end if;
 new.finished_at:=clock_timestamp();
 if new.status='accepted' then
   begin
     new.activity_id:=scheduler.record_dispatch_activity(new);
   exception when others then
     -- Never lose an SMTP acceptance or resend because the timeline failed.
     new.activity_id:=null;
     raise warning 'Dispatch % activity failed (%)',new.id,sqlstate;
   end;
 end if;
 return new;
end $$;
drop trigger if exists dispatch_finish on scheduler.proposal_dispatches;
create trigger dispatch_finish before update of status on scheduler.proposal_dispatches
for each row execute function scheduler.finish_proposal_dispatch();

create or replace function scheduler.retry_dispatch_activity(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare d scheduler.proposal_dispatches%rowtype;
begin
 if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
 select * into strict d from scheduler.proposal_dispatches where id=p_id and status='accepted' for update;
 if d.activity_id is null then
   update scheduler.proposal_dispatches set activity_id=scheduler.record_dispatch_activity(d) where id=d.id;
 end if;
end $$;

create or replace function scheduler.proposal_history(p_kind text default null,p_org uuid default null)
returns table(id uuid,kind text,organization_id uuid,organization_name text,actor_name text,contact_name text,
 email text,title text,mail_subject text,mail_body text,started_at timestamptz,status text,logged boolean)
language plpgsql stable security definer set search_path='' as $$
declare admin_access boolean:=scheduler.can_read_work_transfers();
begin
 if not admin_access and (p_org is null or p_kind is null or not scheduler.proposal_scope(auth.uid(),p_kind,p_org))
 then raise insufficient_privilege; end if;
 return query select d.id,d.kind,d.organization_id,d.organization_name,d.actor_name,d.contact_name,
 d.email,d.title,d.mail_subject,case when admin_access then d.mail_body end,d.started_at,
 case when d.status='sending' and d.started_at<now()-interval '5 minutes' then 'unknown' else d.status end,
 d.activity_id is not null
 from scheduler.proposal_dispatches d where (p_kind is null or d.kind=p_kind) and (p_org is null or d.organization_id=p_org);
end $$;
revoke all on function scheduler.proposal_history(text,uuid),scheduler.retry_dispatch_activity(uuid) from public,anon;
grant execute on function scheduler.proposal_history(text,uuid),scheduler.retry_dispatch_activity(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
