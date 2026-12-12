-- Apply after the scheduler schema. Only trusted transfer procedures may append outcomes.
begin;
create table if not exists scheduler.work_transfers (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null,
  to_user_id uuid not null,
  transferred_by uuid not null,
  from_name text not null,
  to_name text not null,
  operator_name text not null,
  transferred_at timestamptz not null default clock_timestamp(),
  reason text not null check (length(btrim(reason)) between 1 and 100),
  memo text check (length(memo) <= 2000),
  status text not null check (status in ('completed','failed')),
  failure_code text check (failure_code ~ '^[A-Z0-9_]{1,64}$'),
  retry_of uuid references scheduler.work_transfers(id),
  item_count integer not null check (item_count > 0),
  check (from_user_id <> to_user_id),
  check ((status = 'failed') = (failure_code is not null))
);
create index if not exists work_transfers_recent on scheduler.work_transfers(transferred_at desc, id desc);
create index if not exists work_transfers_retry on scheduler.work_transfers(retry_of);
-- A batch has a single owner pair and atomic outcome, inherited by every item.
create table if not exists scheduler.work_transfer_items (
  transfer_id uuid not null references scheduler.work_transfers(id),
  entity_type text not null check (entity_type in ('school','sales_organization','interview')),
  entity_id text not null check (length(btrim(entity_id)) between 1 and 100),
  entity_name text not null check (length(btrim(entity_name)) between 1 and 300),
  primary key (transfer_id, entity_type, entity_id)
);
create index if not exists work_transfer_entity on scheduler.work_transfer_items(entity_type, entity_id);
alter table scheduler.work_transfers enable row level security;
alter table scheduler.work_transfer_items enable row level security;
revoke all on scheduler.work_transfers, scheduler.work_transfer_items from public, anon, authenticated, service_role;
grant select on scheduler.work_transfers, scheduler.work_transfer_items to authenticated;

create or replace function scheduler.can_read_work_transfers()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.users where id = auth.uid()
    and raw_app_meta_data->>'role' in ('admin','super_admin')
    and (banned_until is null or banned_until <= now()));
$$;
revoke all on function scheduler.can_read_work_transfers() from public, anon;
grant execute on function scheduler.can_read_work_transfers() to authenticated;
drop policy if exists transfer_history_admin on scheduler.work_transfers;
create policy transfer_history_admin on scheduler.work_transfers for select to authenticated
  using ((select scheduler.can_read_work_transfers()));
drop policy if exists transfer_items_admin on scheduler.work_transfer_items;
create policy transfer_items_admin on scheduler.work_transfer_items for select to authenticated
  using ((select scheduler.can_read_work_transfers()));

-- Invoke as the owner from a SECURITY DEFINER transfer RPC, never from a client.
create or replace function scheduler.record_work_transfer(
  p_from uuid, p_to uuid, p_reason text, p_items jsonb,
  p_memo text default null, p_failure_code text default null, p_retry_of uuid default null
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_id uuid;
  v_actor uuid := auth.uid();
begin
  if not scheduler.can_read_work_transfers() then
    raise exception 'administrator required' using errcode = '42501';
  end if;
  if p_retry_of is not null and not exists (
    select 1 from scheduler.work_transfers where id = p_retry_of and status = 'failed'
      and from_user_id = p_from and to_user_id = p_to
  ) then raise exception 'invalid retry'; end if;

  insert into scheduler.work_transfers
    (from_user_id,to_user_id,transferred_by,from_name,to_name,operator_name,
     reason,memo,status,failure_code,retry_of,item_count)
  select f.id,t.id,a.id,
    coalesce(nullif(btrim(f.raw_user_meta_data->>'full_name'),''), f.id::text),
    coalesce(nullif(btrim(t.raw_user_meta_data->>'full_name'),''), t.id::text),
    coalesce(nullif(btrim(a.raw_user_meta_data->>'full_name'),''), a.id::text),
    btrim(p_reason),nullif(btrim(p_memo),''),
    case when p_failure_code is null then 'completed' else 'failed' end,
    p_failure_code,p_retry_of,jsonb_array_length(p_items)
  from auth.users f, auth.users t, auth.users a
  where f.id = p_from and t.id = p_to and a.id = v_actor
  returning id into strict v_id;

  insert into scheduler.work_transfer_items(transfer_id,entity_type,entity_id,entity_name)
    select v_id,entity_type,entity_id,btrim(entity_name)
    from jsonb_to_recordset(p_items) as i(entity_type text, entity_id text, entity_name text);
  if p_retry_of is not null and exists (
    select entity_type,entity_id from scheduler.work_transfer_items
    where transfer_id in (v_id,p_retry_of) group by entity_type,entity_id having count(*) <> 2
  ) then raise exception 'retry targets changed'; end if;
  return v_id;
end;
$$;
revoke all on function scheduler.record_work_transfer(uuid,uuid,text,jsonb,text,text,uuid)
  from public, anon, authenticated, service_role;
commit;
