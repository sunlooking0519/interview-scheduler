begin;
create table if not exists scheduler.fax_drive_preferences (
 owner_id uuid primary key references auth.users(id) on delete cascade,
 folder_id text not null check (folder_id ~ '^[A-Za-z0-9_-]+$'),
 folder_name text not null,
 link_editable boolean not null default false
);
alter table scheduler.fax_drive_preferences enable row level security;
revoke all on scheduler.fax_drive_preferences from public,anon,authenticated;
grant select on scheduler.fax_drive_preferences to authenticated;
drop policy if exists fax_folder_owner on scheduler.fax_drive_preferences;
create policy fax_folder_owner on scheduler.fax_drive_preferences for select to authenticated
 using (owner_id = (select auth.uid()));
notify pgrst, 'reload schema';
commit;
