-- After school-management, school-follow-up and work-transfer-history.
begin;
create or replace function scheduler.transfer_schools(
  p_from uuid, p_to uuid, p_school_ids uuid[], p_reason text,
  p_memo text default null, p_retry_of uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_items jsonb;
  v_owned boolean;
  v_failure text;
begin
  if not scheduler.can_read_work_transfers() then
    raise exception 'administrator required' using errcode = '42501';
  end if;
  if p_from = p_to or coalesce(cardinality(p_school_ids),0) not between 1 and 5000
    or cardinality(p_school_ids) <> (select count(distinct id) from unnest(p_school_ids) as s(id))
    or coalesce(length(btrim(p_reason)),0) not between 1 and 100 or length(p_memo) > 2000 then
    raise exception 'invalid transfer' using errcode = '22023';
  end if;
  perform id from auth.users where id in (p_from,p_to) order by id for share;
  if not exists (select from auth.users where id = p_from
      and raw_app_meta_data->>'role' in ('instructor','on_leave','resigned'))
    or not exists (select from auth.users where id = p_to
      and raw_app_meta_data->>'role' = 'instructor' and (banned_until is null or banned_until <= now())) then
    raise exception 'invalid manager' using errcode = '22023';
  end if;

  select jsonb_agg(jsonb_build_object('entity_type','school','entity_id',id,'entity_name',name)),
         bool_and(assigned_to is not distinct from p_from)
    into v_items,v_owned
    from (select id,name,assigned_to from scheduler.schools
          where id = any(p_school_ids) order by id for update) locked;
  if coalesce(jsonb_array_length(v_items),0) <> cardinality(p_school_ids) then
    raise exception 'missing school' using errcode = '22023';
  end if;
  if not v_owned then
    v_failure := 'ASSIGNMENT_CHANGED';
  else
    begin
      if scheduler.assign_schools(p_school_ids,p_to) <> cardinality(p_school_ids) then
        raise exception 'assignment count mismatch';
      end if;
    exception when others then
      v_failure := 'ASSIGNMENT_FAILED';
    end;
  end if;
  -- A failure in the audit insert must also roll back any assignment changes.
  return scheduler.record_work_transfer(p_from,p_to,p_reason,v_items,p_memo,v_failure,p_retry_of);
end;
$$;
revoke all on function scheduler.transfer_schools(uuid,uuid,uuid[],text,text,uuid) from public, anon;
grant execute on function scheduler.transfer_schools(uuid,uuid,uuid[],text,text,uuid) to authenticated;
commit;
notify pgrst, 'reload schema';
