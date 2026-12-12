-- Disposable, empty local database only. Never run against Supabase.
create role authenticated; create role anon; create role service_role;
create schema auth; create schema scheduler;
grant usage on schema scheduler to authenticated;
create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub')::uuid$$;
create table auth.users(id uuid primary key, raw_app_meta_data jsonb, raw_user_meta_data jsonb, banned_until timestamptz);
insert into auth.users values
('00000000-0000-4000-8000-000000000001','{"role":"admin"}','{}',null),
('00000000-0000-4000-8000-000000000002','{"role":"instructor"}','{"full_name":"인계자"}',null),
('00000000-0000-4000-8000-000000000003','{"role":"instructor"}','{}',null);
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
create function auth.jwt() returns jsonb language sql stable security definer as $$
  select jsonb_build_object('app_metadata',raw_app_meta_data) from auth.users where id = auth.uid()
$$;
