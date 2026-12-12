-- Phase 6. Install after sales-merge-migration.sql.
begin;
set local lock_timeout = '5s';

-- A token can outlive a staff assignment. Check current status as well as the JWT.
create or replace function scheduler.active_transfer_staff()
returns boolean language sql stable security definer set search_path='' as $$
  select exists (select from auth.users u where u.id=auth.uid()
    and u.raw_app_meta_data->>'role' in ('admin','super_admin','instructor')
    and u.raw_app_meta_data->>'role'=auth.jwt()->'app_metadata'->>'role'
    and (u.banned_until is null or u.banned_until<=now()));
$$;
revoke all on function scheduler.active_transfer_staff() from public,anon;
grant execute on function scheduler.active_transfer_staff() to authenticated;

-- SECURITY DEFINER school RPCs bypass RLS, so also check user-originated writes.
create or replace function scheduler.guard_school_staff_write()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is not null and not scheduler.active_transfer_staff() then
    raise exception 'Inactive school staff' using errcode='42501';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function scheduler.guard_school_staff_write() from public,anon,authenticated;

do $$
declare tbl text;
begin
  foreach tbl in array array['schools','school_assignment_history','school_contact_history',
    'school_contact_history_revisions','sales_workspaces'] loop
    if to_regclass('scheduler.'||tbl) is null then continue; end if;
    execute format('drop policy if exists active_staff_only on scheduler.%I',tbl);
    execute format('create policy active_staff_only on scheduler.%I as restrictive for all to authenticated
      using ((select scheduler.active_transfer_staff())) with check ((select scheduler.active_transfer_staff()))',tbl);
    if tbl <> 'sales_workspaces' then
      execute format('drop trigger if exists guard_school_staff_write on scheduler.%I',tbl);
      execute format('create trigger guard_school_staff_write before insert or update or delete on scheduler.%I
        for each row execute function scheduler.guard_school_staff_write()',tbl);
    end if;
  end loop;
end;
$$;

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
    select i.entity_type, i.entity_id, coalesce(m.target_before->>'id',i.entity_id)::uuid as current_id,
      m.transfer_id is not null as merged
    from scheduler.work_transfer_items i
    left join scheduler.sales_merge_archive m on m.transfer_id=i.transfer_id and m.source_before->>'id'=i.entity_id
    where i.transfer_id=p_id and i.entity_type in ('school','sales_organization')
  ), ownership as (
    select t.*, case when t.entity_type='school' then s.assigned_to else w.owner_user_id end owner_id,
      s.id is not null or o.id is not null as present
    from targets t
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
