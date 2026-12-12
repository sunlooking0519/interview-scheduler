-- Disposable database only. Stub the Storage schema used by the original policies.
create schema storage;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(bucket_id text, name text);
alter table storage.objects enable row level security;
grant usage on schema storage,auth to authenticated;
grant select on storage.objects to authenticated;
