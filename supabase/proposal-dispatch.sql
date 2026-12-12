begin;
set local lock_timeout='5s';
create table if not exists scheduler.proposal_dispatches (
 id uuid primary key, actor uuid not null, kind text not null, organization_id uuid not null,
 revision uuid not null, email text not null, proposal_id uuid not null, title text not null,
 started_at timestamptz not null default clock_timestamp(),
 status text not null default 'sending' check(status in ('sending','accepted','failed','unknown'))
);
create index if not exists proposal_dispatch_recent on scheduler.proposal_dispatches(lower(email),proposal_id,started_at);
alter table scheduler.proposal_dispatches enable row level security;
revoke all on scheduler.proposal_dispatches from public,anon,authenticated;
grant select(id,status),update(status) on scheduler.proposal_dispatches to service_role;

create or replace function scheduler.proposal_scope(p_actor uuid,p_kind text,p_org uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from auth.users u where u.id=p_actor
   and (u.banned_until is null or u.banned_until<=now())
   and u.raw_app_meta_data->>'role' in ('admin','super_admin','instructor')
   and case p_kind
    when 'school' then exists(select from scheduler.schools s where s.id=p_org and s.excluded_at is null
      and (s.assigned_to=u.id or u.raw_app_meta_data->>'role' in ('admin','super_admin')))
    when 'sales' then exists(select from scheduler.sales_organizations o
      join scheduler.sales_workspaces w on w.id=o.workspace_id where o.id=p_org
      and (w.owner_user_id=u.id or u.raw_app_meta_data->>'role' in ('admin','super_admin')))
    else false end)
$$;
revoke all on function scheduler.proposal_scope(uuid,text,uuid) from public,anon,authenticated;

create or replace function scheduler.proposal_options(p_kind text,p_org uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.proposal_scope(auth.uid(),p_kind,p_org) then raise insufficient_privilege; end if;
 return jsonb_build_object(
  'recipients',coalesce((select jsonb_agg(jsonb_build_object('revision',revision,'contact',contact,'email',email) order by contact,email)
   from scheduler.proposal_recipients where kind=p_kind and organization_id=p_org and state='approved'
   and scheduler.recipient_block(email) is null),'[]'::jsonb),
  'files',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title,'guidance',guidance) order by created_at desc)
   from scheduler.proposal_library where enabled),'[]'::jsonb));
end $$;
revoke all on function scheduler.proposal_options(text,uuid) from public,anon;
grant execute on function scheduler.proposal_options(text,uuid) to authenticated;

-- Only the server can reserve a delivery. Recheck after downloading the PDF.
create or replace function scheduler.reserve_proposal(p_actor uuid,p_kind text,p_org uuid,p_revision uuid,
 p_file uuid,p_title text,p_request uuid)
returns text language plpgsql security definer set search_path='' as $$
declare address text;
begin
 select email into strict address from scheduler.proposal_recipients
 where kind=p_kind and organization_id=p_org and revision=p_revision and state='approved' for share;
 perform pg_advisory_xact_lock(hashtextextended(lower(address),0));
 if not scheduler.proposal_scope(p_actor,p_kind,p_org) or scheduler.recipient_block(address) is not null
   or not exists(select from scheduler.proposal_library where id=p_file and enabled and title=p_title for share)
 then raise insufficient_privilege; end if;
 if exists(select from scheduler.proposal_dispatches where lower(email)=lower(address) and proposal_id=p_file
    and status<>'failed' and started_at>clock_timestamp()-interval '10 minutes')
 then return null; end if;
 insert into scheduler.proposal_dispatches(id,actor,kind,organization_id,revision,email,proposal_id,title)
 values(p_request,p_actor,p_kind,p_org,p_revision,address,p_file,p_title);
 return address;
end $$;
revoke all on function scheduler.reserve_proposal(uuid,text,uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function scheduler.reserve_proposal(uuid,text,uuid,uuid,uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
