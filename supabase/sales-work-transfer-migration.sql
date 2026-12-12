-- Phase 4. Apply after work-transfer-history and sales-manager-workspaces.
begin;
set local lock_timeout = '5s';

-- Keep the original author immutable. Only the transfer procedure runs with
-- both its owner's privileges and the destination marker during the update.
create or replace function scheduler.transfer_sales_organizations(
  p_from uuid, p_to uuid, p_organization_ids uuid[], p_reason text,
  p_memo text default null, p_retry_of uuid default null
) returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_source uuid;
  v_target uuid;
  v_items jsonb;
  v_owned boolean;
  v_failure text;
  v_changed integer;
begin
  if not scheduler.can_read_work_transfers() then
    raise exception 'administrator required' using errcode = '42501';
  end if;
  if p_from = p_to or coalesce(cardinality(p_organization_ids),0) not between 1 and 5000
    or cardinality(p_organization_ids) <> (select count(distinct id) from unnest(p_organization_ids) as s(id))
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
  select id into v_source from scheduler.sales_workspaces where owner_user_id = p_from;
  select jsonb_agg(jsonb_build_object('entity_type','sales_organization','entity_id',id,'entity_name',name)),
         bool_and(workspace_id is not distinct from v_source)
    into v_items,v_owned
    from (select id,name,workspace_id from scheduler.sales_organizations
          where id = any(p_organization_ids) order by id for update) locked;
  if coalesce(jsonb_array_length(v_items),0) <> cardinality(p_organization_ids) then
    raise exception 'missing organization' using errcode = '22023';
  end if;
  if not v_owned then
    v_failure := 'ASSIGNMENT_CHANGED';
  else
    begin
      insert into scheduler.sales_workspaces(owner_user_id) values (p_to)
        on conflict (owner_user_id) do nothing;
      select id into strict v_target from scheduler.sales_workspaces where owner_user_id = p_to;
      perform set_config('scheduler.transfer_target',v_target::text,true);
      update scheduler.sales_organizations set workspace_id = v_target
        where id = any(p_organization_ids) and workspace_id = v_source;
      get diagnostics v_changed = row_count;
      perform set_config('scheduler.transfer_target','',true);
      if v_changed <> cardinality(p_organization_ids) then raise exception 'ownership changed'; end if;
    exception when unique_violation then
      v_failure := 'DUPLICATE_ORGANIZATION';
    when others then
      v_failure := 'ASSIGNMENT_FAILED';
    end;
  end if;
  return scheduler.record_work_transfer(p_from,p_to,p_reason,v_items,p_memo,v_failure,p_retry_of);
end;
$$;
revoke all on function scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid) from public, anon;
grant execute on function scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid) to authenticated;

create or replace function scheduler.keep_sales_workspace_owner()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.created_by is distinct from old.created_by or
     (new.workspace_id is distinct from old.workspace_id and (
       current_user is distinct from (select pg_get_userbyid(proowner) from pg_proc
         where oid = 'scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid)'::regprocedure)
       or current_setting('scheduler.transfer_target',true) is distinct from new.workspace_id::text
       or not scheduler.can_read_work_transfers())) then
    raise exception 'Sales workspace ownership cannot be changed' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Reassignment must not appear as a new sales contact.
create or replace function scheduler.touch_sales_organization()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := case when new.workspace_id is distinct from old.workspace_id then old.updated_at else now() end;
  return new;
end;
$$;

-- Resolve active membership even for a previously issued JWT.
create or replace function scheduler.is_sales_workspace_member(p_workspace_id uuid)
returns boolean language sql volatile security definer set search_path = '' as $$
  select exists (select from auth.users u where u.id = auth.uid()
    and (u.banned_until is null or u.banned_until <= now())
    and (u.raw_app_meta_data->>'role' in ('admin','super_admin') or
      (u.raw_app_meta_data->>'role' = 'instructor' and exists (
        select from scheduler.sales_workspaces w where w.id = p_workspace_id and w.owner_user_id = u.id))));
$$;

-- Upgrade installed optional RPCs without replacing unrelated deployment-specific logic.
-- Abort on an unknown definition rather than leave a creator-based authorization check.
do $$
declare
  patch record;
  ref regprocedure;
  body text;
begin
  if to_regclass('scheduler.sales_organizations_workspace_name_key') is null
    or to_regprocedure('scheduler.can_read_work_transfers()') is null
    or not exists (select from pg_trigger where tgrelid='scheduler.sales_organizations'::regclass
      and tgname='keep_sales_workspace_owner' and tgenabled in ('O','A')) then
    raise exception 'Required workspace safeguards or transfer history missing';
  end if;
  for patch in select * from (values
    ('scheduler.delete_sales_activity(uuid,integer)',
     'select created_by into v_owner from scheduler.sales_organizations
  where id = v_activity.organization_id;',
     'select w.owner_user_id into strict v_owner from scheduler.sales_organizations o
       join scheduler.sales_workspaces w on w.id=o.workspace_id
       where o.id=v_activity.organization_id and scheduler.is_sales_workspace_member(o.workspace_id) for update of o;'),
    ('scheduler.delete_sales_organization(uuid,text,jsonb)',
     'v_organization.created_by <> auth.uid()',
     '(v_organization.workspace_id is distinct from scheduler.current_sales_workspace_id() or not scheduler.is_sales_workspace_member(v_organization.workspace_id))'),
    ('scheduler.preview_sales_organization_deletion(uuid)',
     'select name, created_by into v_name, v_owner from scheduler.sales_organizations
  where id = p_organization_id;',
     'select o.name,w.owner_user_id into v_name,v_owner from scheduler.sales_organizations o
       join scheduler.sales_workspaces w on w.id=o.workspace_id
       where o.id=p_organization_id and scheduler.is_sales_workspace_member(o.workspace_id);'),
    ('scheduler.apply_sales_excel_import(text,jsonb)',
     'and created_by = v_user for update;',
     'and workspace_id = scheduler.current_sales_workspace_id() and scheduler.is_sales_workspace_member(workspace_id) for update;')
  ) as patches(signature,original,replacement) loop
    ref := to_regprocedure(patch.signature);
    if ref is null then continue; end if;
    body := replace(pg_get_functiondef(ref),chr(13),'');
    if strpos(body,patch.original) > 0 then
      execute replace(body,patch.original,patch.replacement);
    elsif strpos(body,patch.replacement) = 0 then
      raise exception 'Review deployed ownership check in %',patch.signature;
    end if;
  end loop;
end;
$$;
-- The web app checks this before exposing the transfer form during rollout.
create or replace function scheduler.sales_transfer_ready()
returns boolean language sql stable security invoker set search_path = '' as $$
  select scheduler.can_read_work_transfers() and has_function_privilege(current_user,
    'scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid)', 'execute');
$$;
revoke all on function scheduler.sales_transfer_ready() from public, anon;
grant execute on function scheduler.sales_transfer_ready() to authenticated;
notify pgrst, 'reload schema';
commit;
select to_regprocedure('scheduler.transfer_sales_organizations(uuid,uuid,uuid[],text,text,uuid)') as sales_rpc;
