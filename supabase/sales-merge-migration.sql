-- Phase 5. Install after sales-work-transfer. No business data is changed on installation.
begin;
set local lock_timeout = '5s';
create table if not exists scheduler.sales_merge_archive (
  transfer_id uuid primary key references scheduler.work_transfers(id),
  source_before jsonb not null,
  target_before jsonb not null,
  status_choice text not null check (status_choice in ('source','target')),
  schedule_choice text not null check (schedule_choice in ('source','target'))
);
alter table scheduler.sales_merge_archive enable row level security;
revoke all on scheduler.sales_merge_archive from public, anon, authenticated, service_role;

create or replace function scheduler.preview_sales_conflicts(p_from uuid,p_to uuid,p_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  src uuid;
  dst uuid;
  pairs jsonb;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  if p_from = p_to or coalesce(cardinality(p_ids),0) not between 1 and 5000
    or not exists(select from auth.users where id=p_from and raw_app_meta_data->>'role' in ('resigned','on_leave','instructor'))
    or not exists(select from auth.users where id=p_to and raw_app_meta_data->>'role'='instructor'
      and (banned_until is null or banned_until <= now())) then raise invalid_parameter_value; end if;
  select id into src from scheduler.sales_workspaces where owner_user_id=p_from;
  select id into dst from scheduler.sales_workspaces where owner_user_id=p_to;
  if (select count(*) from scheduler.sales_organizations where workspace_id=src and id=any(p_ids)) <> cardinality(p_ids)
    then raise exception 'selection changed'; end if;
  select jsonb_agg(jsonb_build_object(
    'source',jsonb_build_object('id',a.id,'name',a.name,'region',a.region,'address',a.address,
      'stage',a.stage,'action',a.next_action,'due',a.next_action_at,'status',a.follow_up_status),
    'target',jsonb_build_object('id',b.id,'name',b.name,'region',b.region,'address',b.address,
      'stage',b.stage,'action',b.next_action,'due',b.next_action_at,'status',b.follow_up_status),
    'version',md5(jsonb_build_array(a,b)::text)) order by a.name,a.id)
    into pairs from scheduler.sales_organizations a join scheduler.sales_organizations b
      on lower(regexp_replace(btrim(a.name),'[[:space:]]+',' ','g')) =
         lower(regexp_replace(btrim(b.name),'[[:space:]]+',' ','g'))
    where a.workspace_id=src and b.workspace_id=dst and a.id=any(p_ids);
  return coalesce(pairs,'[]'::jsonb);
end;
$$;

-- Each merge is independently confirmed. Snapshot both original profiles before consolidation.
create or replace function scheduler.merge_sales_pair(
  p_from uuid,p_to uuid,p_source uuid,p_target uuid,p_version text,
  p_status text,p_schedule text,p_reason text,p_memo text default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  a scheduler.sales_organizations%rowtype;
  b scheduler.sales_organizations%rowtype;
  pair jsonb;
  receipt uuid;
  relation_name text;
  detail jsonb;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  if coalesce(p_status,'') not in ('source','target') or coalesce(p_schedule,'') not in ('source','target')
    or p_target is null or p_version is null or p_source=p_target then raise invalid_parameter_value; end if;
  perform id from auth.users where id in (p_from,p_to) order by id for share;
  perform id from scheduler.sales_organizations where id in (p_source,p_target) order by id for update;
  pair := scheduler.preview_sales_conflicts(p_from,p_to,array[p_source])->0;
  if pair->'target'->>'id' is distinct from p_target::text or pair->>'version' is distinct from p_version
    then raise exception 'stale preview' using errcode='40001'; end if;
  select * into strict a from scheduler.sales_organizations where id=p_source;
  select * into strict b from scheduler.sales_organizations where id=p_target;
  detail := jsonb_build_array(jsonb_build_object('entity_type','sales_organization','entity_id',a.id,
    'entity_name',a.name || ' (병합 → ' || b.id || ')'));
  begin
    receipt := scheduler.record_work_transfer(p_from,p_to,p_reason,detail,p_memo);
    insert into scheduler.sales_merge_archive values(receipt,to_jsonb(a),to_jsonb(b),p_status,p_schedule);
    -- Refuse to cascade-delete any unknown dependent data.
    if exists(select from pg_constraint c join pg_class t on t.oid=c.conrelid
      where c.confrelid='scheduler.sales_organizations'::regclass and c.contype='f'
      and (t.relnamespace <> 'scheduler'::regnamespace or t.relname not in
        ('sales_contacts','sales_business_cards','sales_activities','sales_meetings','sales_proposals',
         'sales_activity_revisions','sales_recall_import_rows','sales_legacy_excel_rows')
        or c.conkey <> array[(select attnum from pg_attribute where attrelid=t.oid and attname='organization_id')]))
      then raise exception 'unknown dependent table'; end if;
    foreach relation_name in array array['sales_contacts','sales_business_cards','sales_activities',
      'sales_meetings','sales_proposals','sales_activity_revisions','sales_recall_import_rows','sales_legacy_excel_rows'] loop
      if to_regclass('scheduler.'||relation_name) is not null then
        execute format('update scheduler.%I set organization_id=$1 where organization_id=$2',relation_name)
          using b.id,a.id;
      end if;
    end loop;
    update scheduler.sales_organizations set
      stage=case when p_status='source' then a.stage else b.stage end,
      lost_reason=case when p_status='source' then a.lost_reason else b.lost_reason end,
      follow_up_status=case when p_status='source' then a.follow_up_status else b.follow_up_status end,
      next_action=case when p_schedule='source' then a.next_action else b.next_action end,
      next_action_at=case when p_schedule='source' then a.next_action_at else b.next_action_at end,
      next_action_type=case when p_schedule='source' then a.next_action_type else b.next_action_type end,
      next_contact_id=case when p_schedule='source' then a.next_contact_id else b.next_contact_id end,
      last_contact_at=greatest(a.last_contact_at,b.last_contact_at),
      last_follow_up_round=greatest(a.last_follow_up_round,b.last_follow_up_round),
      notes=nullif(concat_ws(E'\n',nullif(b.notes,''),nullif(a.notes,'')),''),
      interest_tags=array(select distinct unnest(a.interest_tags||b.interest_tags)),
      website=coalesce(b.website,a.website),address=coalesce(b.address,a.address),region=coalesce(b.region,a.region)
      where id=b.id;
    delete from scheduler.sales_organizations where id=a.id;
    if not found then raise exception 'source unavailable'; end if;
  exception when others then
    receipt := scheduler.record_work_transfer(p_from,p_to,p_reason,detail,p_memo,'MERGE_FAILED');
  end;
  return receipt;
end;
$$;
revoke all on function scheduler.preview_sales_conflicts(uuid,uuid,uuid[]),
  scheduler.merge_sales_pair(uuid,uuid,uuid,uuid,text,text,text,text,text) from public,anon;
grant execute on function scheduler.preview_sales_conflicts(uuid,uuid,uuid[]),
  scheduler.merge_sales_pair(uuid,uuid,uuid,uuid,text,text,text,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
