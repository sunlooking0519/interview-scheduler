-- Phase 7: move future bookings without changing the candidate or appointment.
begin;
set local lock_timeout = '5s';

create or replace function scheduler.preview_interview_transfer(p_from uuid,p_to uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  if p_from=p_to or not exists(select from auth.users where id=p_from
      and raw_app_meta_data->>'role' in ('instructor','on_leave','resigned'))
    or not exists(select from auth.users where id=p_to and raw_app_meta_data->>'role'='instructor'
      and (banned_until is null or banned_until<=now())) then raise invalid_parameter_value; end if;
  select jsonb_agg(jsonb_build_object(
    'id',i.id::text,'name',i.name,'date',i.interview_date,'time',i.interview_time,
    'state',case when exists(select from scheduler.interviews t where t.owner_id=p_to
      and t.status='confirmed' and t.interview_date=i.interview_date and t.interview_time=i.interview_time)
      then 'booked' when s.enabled is true then 'open' else 'closed' end)
    order by i.interview_date,i.interview_time,i.id)
  into result from scheduler.interviews i
  left join scheduler.interview_time_slots s on s.owner_id=p_to
    and s.interview_date=i.interview_date::date and s.interview_time=i.interview_time
  where i.owner_id=p_from and i.status='confirmed' and i.hired_at is null
    and i.interview_date::date + i.interview_time::time > statement_timestamp() at time zone 'Asia/Seoul';
  return coalesce(result,'[]'::jsonb);
end;
$$;

create or replace function scheduler.transfer_interviews(p_from uuid,p_to uuid,p_selection jsonb,
  p_reason text,p_memo text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  ids bigint[];
  items jsonb;
  expected integer;
  changed integer;
  failure text;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  expected:=jsonb_array_length(p_selection);
  if p_from=p_to or coalesce(expected,0) not between 1 and 1000
    or coalesce(length(btrim(p_reason)),0) not between 1 and 100 or length(p_memo)>2000
    then raise invalid_parameter_value; end if;
  select array_agg(distinct (v->>'id')::bigint) into ids from jsonb_array_elements(p_selection) v;
  if cardinality(ids)<>expected or array_position(ids,null) is not null then raise invalid_parameter_value; end if;
  perform id from auth.users where id in (p_from,p_to) order by id for share;
  if not exists(select from auth.users where id=p_from
      and raw_app_meta_data->>'role' in ('instructor','on_leave','resigned'))
    or not exists(select from auth.users where id=p_to and raw_app_meta_data->>'role'='instructor'
      and (banned_until is null or banned_until<=clock_timestamp())) then raise invalid_parameter_value; end if;
  perform id from scheduler.interviews where id=any(ids) order by id for update;
  select jsonb_agg(jsonb_build_object('entity_type','interview','entity_id',id::text,
    'entity_name',interview_date||' '||interview_time||' · 예약 #'||id::text))
    into items from scheduler.interviews where id=any(ids);
  if coalesce(jsonb_array_length(items),0)<>expected then raise invalid_parameter_value; end if;
  if exists(select from jsonb_array_elements(p_selection) v
    join scheduler.interviews i on i.id=(v->>'id')::bigint
    where i.owner_id is distinct from p_from or i.status is distinct from 'confirmed' or i.hired_at is not null
      or i.interview_date::text is distinct from v->>'date' or i.interview_time is distinct from v->>'time') then
    failure:='INTERVIEW_CHANGED';
  else
    -- The existing slot trigger does not fire on an owner-only update.
    perform s.interview_time from scheduler.interview_time_slots s join scheduler.interviews i
      on i.interview_date::date=s.interview_date and i.interview_time=s.interview_time
      where i.id=any(ids) and s.owner_id=p_to and s.enabled
      order by s.interview_date,s.interview_time for update of s;
    get diagnostics changed=row_count;
    if changed<>expected then failure:='SLOT_CLOSED';
    elsif exists(select from scheduler.interviews where id=any(ids) and
      interview_date::date + interview_time::time <= clock_timestamp() at time zone 'Asia/Seoul')
      then failure:='INTERVIEW_CHANGED';
    else
      begin
        update scheduler.interviews set owner_id=p_to where id=any(ids) and owner_id=p_from;
        get diagnostics changed=row_count;
        if changed<>expected then raise exception 'Interview count changed'; end if;
      exception when unique_violation then failure:='SLOT_BOOKED';
      end;
    end if;
  end if;
  return scheduler.record_work_transfer(p_from,p_to,p_reason,items,p_memo,failure);
end;
$$;
revoke all on function scheduler.preview_interview_transfer(uuid,uuid),
 scheduler.transfer_interviews(uuid,uuid,jsonb,text,text) from public,anon;
grant execute on function scheduler.preview_interview_transfer(uuid,uuid),
 scheduler.transfer_interviews(uuid,uuid,jsonb,text,text) to authenticated;

-- Compare at read time: a later reassignment is not evidence that the original transfer failed.
create or replace function scheduler.verify_work_transfer(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  receipt scheduler.work_transfers%rowtype;
  result jsonb;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  select * into strict receipt from scheduler.work_transfers where id=p_id and status='completed';
  with targets as (
    select i.entity_type, i.entity_id, case when i.entity_type<>'interview' then coalesce(m.target_before->>'id',i.entity_id)::uuid end as current_id,
      m.transfer_id is not null as merged
    from scheduler.work_transfer_items i
    left join scheduler.sales_merge_archive m on m.transfer_id=i.transfer_id and m.source_before->>'id'=i.entity_id
    where i.transfer_id=p_id and i.entity_type in ('school','sales_organization','interview')
  ), ownership as (
    select t.*, case when t.entity_type='school' then s.assigned_to when t.entity_type='interview' then r.owner_id else w.owner_user_id end owner_id,
      r.id is not null or s.id is not null or o.id is not null as present
    from targets t
    left join scheduler.interviews r on r.id=case when t.entity_type='interview' then t.entity_id::bigint end
    left join scheduler.schools s on t.entity_type='school' and s.id=t.current_id
    left join scheduler.sales_organizations o on t.entity_type='sales_organization' and o.id=t.current_id
    left join scheduler.sales_workspaces w on w.id=o.workspace_id
  )
  select jsonb_build_object(
    'expected',receipt.item_count,'recorded',count(*),
    'matched',count(*) filter(where owner_id=receipt.to_user_id),
    'changed',count(*) filter(where present and owner_id is distinct from receipt.to_user_id),
    'missing',count(*) filter(where not present),
    'merged',count(*) filter(where merged),
    'active',exists(select from auth.users where id=receipt.to_user_id
      and raw_app_meta_data->>'role'='instructor' and (banned_until is null or banned_until<=now()))
  ) into result from ownership;
  return result;
end;
$$;
revoke all on function scheduler.verify_work_transfer(uuid) from public,anon;
grant execute on function scheduler.verify_work_transfer(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
