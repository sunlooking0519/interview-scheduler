-- Complete the isolated school and sales merge scenarios before this file.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
set role authenticated;
do $$
declare
 receipt uuid;
 report jsonb;
begin
 select transfer_id into strict receipt from scheduler.work_transfer_items where entity_name like '%병합 →%';
 report:=scheduler.verify_work_transfer(receipt);
 if report->>'matched'<>'1' or report->>'merged'<>'1' or report->>'active'<>'true' then
   raise exception 'merge verification error %',report;
 end if;
 select t.id into strict receipt from scheduler.work_transfers t where t.status='completed'
   and exists(select from scheduler.work_transfer_items i where i.transfer_id=t.id and i.entity_type='school');
 report:=scheduler.verify_work_transfer(receipt);
 if report->>'matched'<>'2' or report->>'recorded'<>'2' then raise exception 'school verification error %',report; end if;
 perform scheduler.assign_schools(array[(select entity_id::uuid from scheduler.work_transfer_items where transfer_id=receipt limit 1)],null);
 report:=scheduler.verify_work_transfer(receipt);
 if report->>'changed'<>'1' or report->>'missing'<>'0' then raise exception 'unassignment not detected'; end if;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 if (select count(*) from scheduler.schools)<>1 or (select count(*) from scheduler.school_contact_history)<>1 then
   raise exception 'recipient visibility mismatch'; end if;
 begin
   perform scheduler.verify_work_transfer(receipt);
   raise exception 'instructor could inspect history';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
-- Simulate an unexpired JWT after resignation.
create or replace function auth.jwt() returns jsonb language sql stable as $$
 select '{"app_metadata":{"role":"instructor"}}'::jsonb
$$;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
set role authenticated;
do $$ begin
 if exists(select from scheduler.schools) or exists(select from scheduler.school_contact_history)
   or exists(select from scheduler.sales_workspaces) or exists(select from scheduler.sales_organizations)
   or exists(select from storage.objects) then raise exception 'inactive user still has access'; end if;
end $$;
reset role;
do $$ begin
 begin
   update scheduler.schools set notes='blocked' where assigned_to=auth.uid();
   raise exception 'stale write not blocked';
 exception when insufficient_privilege then null; end;
end $$;
