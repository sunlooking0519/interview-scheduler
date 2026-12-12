-- Test prerequisites missing from the minimal transfer fixture.
alter table auth.users add column if not exists email text;
alter table scheduler.school_contact_history add column if not exists deleted_at timestamptz;
create or replace function auth.jwt() returns jsonb language sql stable security definer as $$
  select jsonb_build_object('app_metadata',raw_app_meta_data) from auth.users where id=auth.uid()
$$;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
