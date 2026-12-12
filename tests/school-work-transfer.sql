-- Only after work-transfer-fixture.sql and the school and history migrations.
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
insert into scheduler.schools(education_office_code,school_code,province,district,level,name,phone,assigned_to,notes)
select 'X',n::text,'지역','구','초등학교','학교'||n,'','00000000-0000-4000-8000-000000000002','기존 메모'
from generate_series(1,3) n;
insert into scheduler.school_contact_history(school_id,recorded_by,contact_date,update_date,contact_method,change_summary)
select id,assigned_to,current_date,current_date,'phone','기존 활동' from scheduler.schools;
update auth.users set raw_app_meta_data='{"role":"resigned"}' where id='00000000-0000-4000-8000-000000000002';
set role authenticated;
do $$
declare
 src uuid := '00000000-0000-4000-8000-000000000002';
 dst uuid := '00000000-0000-4000-8000-000000000003';
 ids uuid[] := (select array_agg(id order by school_code) from scheduler.schools);
 receipt uuid;
begin
 receipt := scheduler.transfer_schools(src,dst,ids[1:2],'퇴사','인계');
 if not exists(select from scheduler.work_transfers where id=receipt and status='completed' and item_count=2)
    or (select count(*) from scheduler.school_assignment_history where previous_assignee=src and new_assignee=dst) <> 2
    or (select count(*) from scheduler.schools where assigned_to=dst and notes='기존 메모') <> 2
    or (select count(*) from scheduler.school_contact_history where recorded_by=src) <> 3
 then raise exception 'assignment or history mismatch'; end if;
 receipt := scheduler.transfer_schools(src,dst,ids,'퇴사');
 if not exists(select from scheduler.work_transfers where id=receipt and failure_code='ASSIGNMENT_CHANGED')
    or not exists(select from scheduler.schools where id=ids[3] and assigned_to=src)
 then raise exception 'stale selection not rejected'; end if;
 begin
   perform scheduler.transfer_schools(dst,src,ids[1:2],'역이관');
   raise exception 'inactive target accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform scheduler.transfer_schools(src,dst,array[ids[3]],'재시도',null,receipt);
   raise exception 'audit mismatch accepted';
 exception when raise_exception then
   if sqlerrm <> 'retry targets changed' then raise; end if;
 end;
 if not exists(select from scheduler.schools where id=ids[3] and assigned_to=src)
   or (select count(*) from scheduler.school_assignment_history) <> 2 then raise exception 'rollback failed'; end if;
 perform set_config('request.jwt.claim.sub',dst::text,true);
 begin
   perform scheduler.transfer_schools(src,dst,ids,'권한 검사');
   raise exception 'instructor accepted';
 exception when insufficient_privilege then null; end;
end;
$$;
reset role;
