begin;
set local lock_timeout='5s';
-- Keep the dispatch snapshot and follow-up IDs intact when duplicate accounts merge.
alter table scheduler.proposal_dispatches add column if not exists original_org uuid;
create or replace function scheduler.move_merged_proposals() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update scheduler.proposal_dispatches set original_org=coalesce(original_org,organization_id),
 organization_id=(new.target_before->>'id')::uuid
 where kind='sales' and organization_id=(new.source_before->>'id')::uuid;
 return new;
end $$;
revoke all on function scheduler.move_merged_proposals() from public,anon,authenticated;
drop trigger if exists move_merged_proposals on scheduler.sales_merge_archive;
create trigger move_merged_proposals after insert on scheduler.sales_merge_archive
for each row execute function scheduler.move_merged_proposals();

create or replace function scheduler.proposal_stats(p_start date,p_end date,p_kind text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.can_read_work_transfers() or not scheduler.active_transfer_staff() then raise insufficient_privilege; end if;
 if p_start>p_end or p_kind not in ('school','sales') then raise invalid_parameter_value; end if;
 return (
 with base as (
 select d.actor,d.actor_name,d.proposal_id,d.title,d.kind,d.organization_id,
 case when d.status='sending' and d.started_at<now()-interval '5 minutes' then 'unknown' else d.status end as status,
 f.replied,case when f.id is null then (d.started_at at time zone 'Asia/Seoul')::date+3 else f.due end as due,
 coalesce(s.assigned_to,w.owner_user_id) as owner_id,
 case when coalesce(s.assigned_to,w.owner_user_id) is null then '미배정'
 when u.banned_until>now() then '접근 차단 · '||coalesce(u.raw_user_meta_data->>'full_name','이름 미등록')
 else coalesce(nullif(u.raw_user_meta_data->>'full_name',''),'이름 미등록') end as owner_name
 from scheduler.proposal_dispatches d
 left join lateral (select * from scheduler.proposal_followups where dispatch_id=d.id order by id desc limit 1) f on true
 left join scheduler.schools s on d.kind='school' and s.id=d.organization_id and s.excluded_at is null
 left join scheduler.sales_organizations o on d.kind='sales' and o.id=d.organization_id
 left join scheduler.sales_workspaces w on w.id=o.workspace_id
 left join auth.users u on u.id=coalesce(s.assigned_to,w.owner_user_id)
 where (p_kind is null or d.kind=p_kind)
 and (p_start is null or d.started_at>= (p_start::timestamp at time zone 'Asia/Seoul'))
 and (p_end is null or d.started_at< ((p_end+1)::timestamp at time zone 'Asia/Seoul'))
 ), totals as (
 select case when grouping(actor)=0 then 'sender' when grouping(proposal_id)=0 then 'file'
 when grouping(owner_id)=0 then 'owner' else 'all' end as section,
 case when grouping(actor)=0 then max(actor_name) when grouping(proposal_id)=0 then max(title)
 when grouping(owner_id)=0 then max(owner_name) end as label,
 count(*) as attempts,count(*) filter(where status='accepted') as accepted,
 count(*) filter(where status='failed') as failed,count(*) filter(where status='unknown') as unknown,
 count(*) filter(where status='sending') as sending,
 count(*) filter(where status='accepted' and replied) as replies,
 count(*) filter(where status='accepted' and due is not null) as open,
 count(*) filter(where status='accepted' and due<=(now() at time zone 'Asia/Seoul')::date) as due
 from base group by grouping sets ((),(actor),(proposal_id),(owner_id)))
 select jsonb_agg(to_jsonb(t) order by t.accepted desc,t.label) from totals t);
end $$;
revoke all on function scheduler.proposal_stats(date,date,text) from public,anon;
grant execute on function scheduler.proposal_stats(date,date,text) to authenticated;
notify pgrst,'reload schema';
commit;
