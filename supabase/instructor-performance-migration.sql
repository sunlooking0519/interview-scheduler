-- Phase 8. No estimates for old business card uploads or historical won stages.
begin;
set local lock_timeout='5s';

create table if not exists scheduler.staff_sales_events (
  event_kind text not null check (event_kind in ('card','won')),
  entity_id uuid not null,
  actor_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(event_kind,entity_id)
);
alter table scheduler.staff_sales_events enable row level security;
revoke all on scheduler.staff_sales_events from public,anon,authenticated,service_role;

create table if not exists scheduler.staff_tracking_start (
  singleton boolean primary key default true check (singleton),
  started_at timestamptz not null default clock_timestamp()
);
alter table scheduler.staff_tracking_start enable row level security;
revoke all on scheduler.staff_tracking_start from public,anon,authenticated,service_role;

create or replace function scheduler.record_staff_sales_event()
returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid();
begin
  if actor is null then return new; end if;
  if tg_table_name='sales_business_cards' then
    insert into scheduler.staff_sales_events(event_kind,entity_id,actor_id)
      values ('card',new.id,actor) on conflict do nothing;
  elsif new.stage='won' and (tg_op='INSERT' or old.stage is distinct from new.stage)
    and exists(select from scheduler.sales_workspaces where id=new.workspace_id and owner_user_id=actor) then
    -- Only count a win in the actor's own workspace. An administrator merging
    -- another instructor's profile must not receive credit for its stage.
    insert into scheduler.staff_sales_events(event_kind,entity_id,actor_id)
      values ('won',new.id,actor) on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke all on function scheduler.record_staff_sales_event() from public,anon,authenticated;
drop trigger if exists staff_card_event on scheduler.sales_business_cards;
create trigger staff_card_event after insert on scheduler.sales_business_cards
  for each row execute function scheduler.record_staff_sales_event();
drop trigger if exists staff_won_event on scheduler.sales_organizations;
create trigger staff_won_event after insert or update of stage on scheduler.sales_organizations
  for each row execute function scheduler.record_staff_sales_event();
insert into scheduler.staff_tracking_start(singleton) values(true) on conflict do nothing;

create or replace function scheduler.instructor_performance(p_start date default null,p_end date default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
  today date := (statement_timestamp() at time zone 'Asia/Seoul')::date;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  p_start:=coalesce(p_start,'-infinity'::date);
  p_end:=coalesce(p_end,today);
  if p_start>p_end or p_end>today then raise invalid_parameter_value; end if;

  with registrations as (
    select id,created_by,created_at from scheduler.sales_organizations
    union all
    select (source_before->>'id')::uuid,(source_before->>'created_by')::uuid,
      (source_before->>'created_at')::timestamptz from scheduler.sales_merge_archive
  ), events(actor,kind,day,qty) as (
    select created_by,'registered',(created_at at time zone 'Asia/Seoul')::date,1 from registrations
    union all
    select recorded_by,'school',contact_date,1 from scheduler.school_contact_history where deleted_at is null
    union all
    select created_by,case coalesce(contact_method,activity_type)
      when 'visit' then 'visit' when 'call' then 'call' when 'email' then 'email' else 'other' end,
      (occurred_at at time zone 'Asia/Seoul')::date,1 from scheduler.sales_activities
      where summary not like '상태 변경 · %'
    union all
    select actor_id,event_kind,(recorded_at at time zone 'Asia/Seoul')::date,1 from scheduler.staff_sales_events
    union all
    select hired_by,'hired',(hired_at at time zone 'Asia/Seoul')::date,1 from scheduler.interviews where hired_at is not null
    union all
    select from_user_id,'sent',(transferred_at at time zone 'Asia/Seoul')::date,item_count
      from scheduler.work_transfers where status='completed'
    union all
    select to_user_id,'received',(transferred_at at time zone 'Asia/Seoul')::date,item_count
      from scheduler.work_transfers where status='completed'
  ), totals as (
    select actor,kind,sum(qty) n from events where day between p_start and p_end group by actor,kind
    union all
    select assigned_to,'schools',count(*) from scheduler.schools where assigned_to is not null group by assigned_to
    union all
    select w.owner_user_id,'organizations',count(*) from scheduler.sales_organizations o
      join scheduler.sales_workspaces w on w.id=o.workspace_id group by w.owner_user_id
    union all
    select owner_id,'upcoming',count(*) from scheduler.interviews
      where owner_id is not null and status='confirmed' and hired_at is null
        and interview_date::date+interview_time::time>statement_timestamp() at time zone 'Asia/Seoul'
      group by owner_id
  ), metrics as (
    select actor,jsonb_object_agg(kind,n) counts from totals group by actor
  ), staff as (
    select coalesce(u.id,m.actor) id,
      coalesce(nullif(btrim(u.raw_user_meta_data->>'full_name'),''),nullif(u.email,''),'기록자 미확인') as name,
      coalesce(u.raw_app_meta_data->>'role','unknown') as role,
      coalesce(m.counts,'{}'::jsonb) counts
    from auth.users u full join metrics m on m.actor=u.id
    where u.raw_app_meta_data->>'role' in ('admin','super_admin','instructor','on_leave','resigned') or m.counts is not null
  )
  select jsonb_build_object('trackingStart',(select started_at from scheduler.staff_tracking_start),
    'rows',coalesce(jsonb_agg(to_jsonb(s) order by name,id),'[]'::jsonb)) into result from staff s;
  return result;
end;
$$;
revoke all on function scheduler.instructor_performance(date,date) from public,anon;
grant execute on function scheduler.instructor_performance(date,date) to authenticated;
notify pgrst,'reload schema';
commit;
