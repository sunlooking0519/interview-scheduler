-- Disposable DB only. See docs/work-transfer-history.md.
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
insert into scheduler.sales_organizations(id,name,kind,created_by,updated_at,next_action)
select ('10000000-0000-4000-8000-00000000000'||n)::uuid, '기관 '||n, 'school', auth.uid(), '2026-01-01','후속 연락'
from generate_series(1,3) n;
insert into scheduler.sales_contacts(organization_id,name) select id,'담당자' from scheduler.sales_organizations;
insert into scheduler.sales_business_cards(organization_id,contact_id,image_path)
select organization_id,id,organization_id||'/'||id||'.jpg' from scheduler.sales_contacts;
insert into storage.objects select 'sales-cards',image_path from scheduler.sales_business_cards;
insert into scheduler.sales_activities(organization_id,contact_id,created_by,activity_type,summary)
select organization_id,id,auth.uid(),'call','통화 기록' from scheduler.sales_contacts;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
set role authenticated;
do $$
declare
 src uuid := '00000000-0000-4000-8000-000000000002';
 dst uuid := '00000000-0000-4000-8000-000000000003';
 ids uuid[] := (select array_agg(id order by id) from scheduler.sales_organizations);
 receipt uuid;
begin
 begin
   update scheduler.sales_organizations set created_by=dst where id=ids[1];
   raise exception 'direct author change';
 exception when insufficient_privilege then null; end;
 receipt := scheduler.transfer_sales_organizations(src,dst,ids[1:1],'업무 분배');
 if not exists(select from scheduler.work_transfers where id=receipt and status='completed' and item_count=1)
 then raise exception 'missing transfer record'; end if;
 begin
   update scheduler.sales_organizations set workspace_id=(select id from scheduler.sales_workspaces where owner_user_id=dst) where id=ids[2];
   raise exception 'direct transfer';
 exception when insufficient_privilege then null; end;
 receipt := scheduler.transfer_sales_organizations(src,dst,ids,'재배정');
 if not exists(select from scheduler.work_transfers where id=receipt and failure_code='ASSIGNMENT_CHANGED')
 then raise exception 'missing stale check'; end if;
 perform set_config('request.jwt.claim.sub',src::text,true);
 if (select count(*) from storage.objects) <> 2 or (select count(*) from scheduler.sales_activities) <> 2
   or exists(select from scheduler.sales_contacts where organization_id=ids[1]) then raise exception 'old access retained'; end if;
 begin
   perform scheduler.preview_sales_organization_deletion(ids[1]);
   raise exception 'old delete access retained';
 exception when no_data_found or insufficient_privilege then null; end;
 begin
   perform scheduler.transfer_sales_organizations(src,dst,ids[2:3],'무단');
   raise exception 'nonadmin transferred';
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub',dst::text,true);
 if (select count(*) from storage.objects) <> 1 or (select count(*) from scheduler.sales_business_cards) <> 1
    or not exists(select from scheduler.sales_contacts where organization_id=ids[1])
    or not exists(select from scheduler.sales_activities where organization_id=ids[1] and created_by=src)
    or not exists(select from scheduler.sales_organizations where id=ids[1] and created_by=src
       and next_action='후속 연락' and updated_at='2026-01-01') then raise exception 'missing transferred data'; end if;
 perform scheduler.preview_sales_organization_deletion(ids[1]);
 insert into scheduler.sales_activities(organization_id,created_by,activity_type,summary) values(ids[1],dst,'call','추가 활동');
 insert into scheduler.sales_organizations(name,kind,created_by) values ('기관   3','school',dst);
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 receipt := scheduler.transfer_sales_organizations(src,dst,ids[2:3],'추가 이관');
 if not exists(select from scheduler.work_transfers where id=receipt and failure_code='DUPLICATE_ORGANIZATION')
    or (select count(*) from scheduler.sales_organizations o join scheduler.sales_workspaces w on w.id=o.workspace_id
       where w.owner_user_id=src) <> 2 then raise exception 'duplicate rollback failed'; end if;
end;
$$;
reset role;
update auth.users set raw_app_meta_data='{"role":"resigned"}' where id='00000000-0000-4000-8000-000000000002';
set role authenticated;
select scheduler.transfer_sales_organizations('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003',
 array['10000000-0000-4000-8000-000000000002']::uuid[],'퇴사');
do $$ begin
 if not exists(select from scheduler.work_transfers where reason='퇴사' and status='completed')
 then raise exception 'resigned source failed'; end if;
end $$;
reset role;
