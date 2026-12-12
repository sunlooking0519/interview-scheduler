-- Continues the sales scenario: source 2 has resigned, recipient 3 is active.
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
insert into scheduler.interviews(id,name,phone,interview_date,interview_time,status,hired_at,owner_id,resume_url)
select n,'지원자'||n,'01000000000',case when n=6 then '2000-01-01' else '2099-01-01' end,
  case when n=7 then '12:00' else (9+n)::text||':00' end,
  case when n=4 then 'cancelled' else 'confirmed' end,case when n=5 then now() end,
  case when n=7 then '00000000-0000-4000-8000-000000000003'::uuid else '00000000-0000-4000-8000-000000000002'::uuid end,
  'resume-'||n from generate_series(1,7) n;
insert into scheduler.interview_time_slots select '2099-01-01'::date,t,true,'00000000-0000-4000-8000-000000000003'::uuid
  from unnest(array['10:00','12:00']) t;
set role authenticated;
do $$
declare
  src uuid:='00000000-0000-4000-8000-000000000002';
  dst uuid:='00000000-0000-4000-8000-000000000003';
  options jsonb:=scheduler.preview_interview_transfer(src,dst);
  receipt uuid;
  chosen jsonb:=jsonb_build_array(options->0);
begin
  if jsonb_array_length(options)<>3 or options->0->>'state'<>'open' or options->1->>'state'<>'closed'
    or options->2->>'state'<>'booked' then raise exception 'wrong preview %',options; end if;
  receipt:=scheduler.transfer_interviews(src,dst,options-2,'퇴사');
  if not exists(select from scheduler.work_transfers where id=receipt and failure_code='SLOT_CLOSED')
    then raise exception 'closed slot not rejected'; end if;
  receipt:=scheduler.transfer_interviews(src,dst,options-1,'퇴사');
  if not exists(select from scheduler.work_transfers where id=receipt and failure_code='SLOT_BOOKED')
    or not exists(select from scheduler.interviews where id=1 and owner_id=src) then raise exception 'collision rollback'; end if;
  receipt:=scheduler.transfer_interviews(src,dst,jsonb_set(chosen,'{0,time}','"11:30"'),'퇴사');
  if not exists(select from scheduler.work_transfers where id=receipt and failure_code='INTERVIEW_CHANGED')
    then raise exception 'stale time accepted'; end if;
  receipt:=scheduler.transfer_interviews(src,dst,chosen,'퇴사');
  if scheduler.verify_work_transfer(receipt)->>'matched' is distinct from '1'
    or (select count(*) from scheduler.interviews where owner_id=src)<>5
    or not exists(select from scheduler.find_candidate_reservations_with_owner('지원자1','01000000000')
      where owner_id=dst::text and id='1' and interview_time='10:00')
    or exists(select from scheduler.work_transfer_items where transfer_id=receipt and entity_name like '%지원자%')
    then raise exception 'verification or candidate lookup failed'; end if;
  perform set_config('request.jwt.claim.sub',dst::text,true);
  if not exists(select from scheduler.interviews where id=1 and resume_url='resume-1')
    then raise exception 'resume not retained'; end if;
  begin
    perform scheduler.transfer_interviews(src,dst,chosen,'거부');
    raise exception 'non-admin accepted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update auth.users set raw_app_meta_data='{"role":"instructor"}' where id='00000000-0000-4000-8000-000000000002';
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
set role authenticated;
do $$ begin
 if exists(select from scheduler.interviews where id=1) then raise exception 'old owner access'; end if;
end $$;
reset role;
