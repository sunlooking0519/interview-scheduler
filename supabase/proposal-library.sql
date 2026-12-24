begin;
-- Restrictive policies also apply when an instructor owns the sales workspace.
do $$
declare t text;
begin
  foreach t in array array['sales_proposals','sales_proposal_versions'] loop
    execute format('alter table scheduler.%I enable row level security',t);
    execute format('drop policy if exists proposal_admin_only on scheduler.%I',t);
    execute format('create policy proposal_admin_only on scheduler.%I as restrictive for all
      using (scheduler.can_read_work_transfers()) with check (scheduler.can_read_work_transfers())',t);
  end loop;
end $$;

-- Protect existing drafts from cascading deletion by non-admins.
create or replace function scheduler.guard_proposal_delete() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  return old;
end $$;
drop trigger if exists proposal_delete_guard on scheduler.sales_proposals;
create trigger proposal_delete_guard before delete on scheduler.sales_proposals
for each row execute function scheduler.guard_proposal_delete();

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('private-proposals','private-proposals',false,16777216,array['application/pdf'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit;
drop policy if exists block_proposal_files on storage.objects;
create policy block_proposal_files on storage.objects as restrictive for all to anon,authenticated
using (bucket_id <> 'private-proposals') with check (bucket_id <> 'private-proposals');

create table if not exists scheduler.proposal_library(
 id uuid primary key,
 title text not null check(length(trim(title)) between 1 and 120),
 guidance text not null check(length(guidance)<=500),
 enabled boolean not null default false,
 created_by uuid not null default auth.uid(),
 created_at timestamptz not null default now()
);
alter table scheduler.proposal_library enable row level security;
revoke all on scheduler.proposal_library from anon,public,authenticated;
grant select,insert,update(title,guidance,enabled) on scheduler.proposal_library to authenticated;
drop policy if exists library_admin on scheduler.proposal_library;
create policy library_admin on scheduler.proposal_library for all to authenticated
using (scheduler.can_read_work_transfers()) with check (scheduler.can_read_work_transfers());
notify pgrst,'reload schema';
commit;
