-- Apply after proposal-batch.sql and proposal-history.sql.
begin;
set local lock_timeout='5s';
alter table scheduler.proposal_dispatches add column if not exists extra_titles text[];

create or replace function scheduler.reserve_batch_attachments(
 p_actor uuid,p_kind text,p_org uuid,p_revision uuid,p_file uuid,p_title text,p_request uuid,
 p_template uuid,p_subject text,p_body text,p_extra_ids uuid[],p_extra_titles text[])
returns text language plpgsql security definer set search_path='' as $$
declare address text; i integer;
begin
 if cardinality(p_extra_ids) is null or cardinality(p_extra_ids) not between 1 and 3
    or cardinality(p_extra_titles) is distinct from cardinality(p_extra_ids)
    or p_file=any(p_extra_ids)
    or (select count(distinct id) from unnest(p_extra_ids) ids(id))<>cardinality(p_extra_ids)
 then raise invalid_parameter_value; end if;
 for i in 1..cardinality(p_extra_ids) loop
   perform 1 from scheduler.proposal_library
     where id=p_extra_ids[i] and title=p_extra_titles[i] and enabled for share;
   if not found then raise invalid_parameter_value; end if;
 end loop;
 address:=scheduler.reserve_batch_proposal(p_actor,p_kind,p_org,p_revision,p_file,p_title,p_request,p_template,p_subject,p_body);
 if address is not null then
   update scheduler.proposal_dispatches set extra_titles=p_extra_titles where id=p_request;
   if not found then raise no_data_found; end if;
 end if;
 return address;
end $$;
revoke all on function scheduler.reserve_batch_attachments(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text,uuid[],text[]) from public,anon,authenticated;
grant execute on function scheduler.reserve_batch_attachments(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text,uuid[],text[]) to service_role;

create or replace function scheduler.proposal_history(p_kind text default null,p_org uuid default null)
returns table(id uuid,kind text,organization_id uuid,organization_name text,actor_name text,contact_name text,
 email text,title text,mail_subject text,mail_body text,started_at timestamptz,status text,logged boolean)
language plpgsql stable security definer set search_path='' as $$
declare admin_access boolean:=scheduler.can_read_work_transfers();
begin
 if not admin_access and (p_org is null or p_kind is null or not scheduler.proposal_scope(auth.uid(),p_kind,p_org))
 then raise insufficient_privilege; end if;
 return query select d.id,d.kind,d.organization_id,d.organization_name,d.actor_name,d.contact_name,
 d.email,concat_ws(' · ',d.title,array_to_string(d.extra_titles,' · ')),d.mail_subject,case when admin_access then d.mail_body end,d.started_at,
 case when d.status='sending' and d.started_at<now()-interval '5 minutes' then 'unknown' else d.status end,
 d.activity_id is not null
 from scheduler.proposal_dispatches d where (p_kind is null or d.kind=p_kind) and (p_org is null or d.organization_id=p_org);
end $$;
notify pgrst,'reload schema';
commit;
