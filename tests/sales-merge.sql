-- Continue the disposable sales-work-transfer test with its remaining duplicate.
create table scheduler.sales_legacy_excel_rows(organization_id uuid references scheduler.sales_organizations(id) on delete cascade);
insert into scheduler.sales_legacy_excel_rows values ('10000000-0000-4000-8000-000000000003');
set role authenticated;
do $$
declare
  src uuid := '00000000-0000-4000-8000-000000000002';
  dst uuid := '00000000-0000-4000-8000-000000000003';
  a uuid := '10000000-0000-4000-8000-000000000003';
  b uuid;
  pair jsonb;
  receipt uuid;
begin
  pair := scheduler.preview_sales_conflicts(src,dst,array[a])->0;
  b := (pair->'target'->>'id')::uuid;
  if b is null then raise exception 'missed duplicate'; end if;
  perform set_config('request.jwt.claim.sub',dst::text,true);
  begin
    perform scheduler.preview_sales_conflicts(src,dst,array[a]);
    raise exception 'unauthorized read';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  update scheduler.sales_organizations set stage='won' where id=b;
  begin
    perform scheduler.merge_sales_pair(src,dst,a,b,pair->>'version','target','source','퇴사');
    raise exception 'stale preview accepted';
  exception when serialization_failure then null; end;
  pair := scheduler.preview_sales_conflicts(src,dst,array[a])->0;
  receipt := scheduler.merge_sales_pair(src,dst,a,b,pair->>'version','target','source','퇴사');
  if not exists(select from scheduler.work_transfers where id=receipt and status='completed')
    or exists(select from scheduler.sales_organizations where id=a)
    or not exists(select from scheduler.sales_organizations where id=b and stage='won' and next_action='후속 연락')
    or not exists(select from scheduler.sales_contacts where organization_id=b)
    or not exists(select from scheduler.sales_business_cards where organization_id=b)
    or not exists(select from scheduler.sales_activities where organization_id=b and created_by=src)
    then raise exception 'lost data'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from scheduler.sales_merge_archive)<>1 or
   (select count(*) from scheduler.sales_legacy_excel_rows)<>1 then raise exception 'archive failed'; end if;
end $$;
