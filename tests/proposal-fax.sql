-- Run against the proposal test fixture with an active administrator.
begin;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
select set_config('request.jwt.claims',jsonb_build_object('sub',auth.uid(),'app_metadata',raw_app_meta_data)::text,true)
 from auth.users where id=auth.uid();
do $$
declare
  r scheduler.proposal_recipients%rowtype;
  f uuid:=gen_random_uuid(); g uuid:=gen_random_uuid(); j uuid; info jsonb;
begin
  assert not has_function_privilege('anon','scheduler.fax_workspace(text,uuid,uuid)','execute');
  assert not has_table_privilege('authenticated','scheduler.fax_jobs','select');
  select * into strict r from scheduler.proposal_recipients where email='sales@example.org';
  insert into scheduler.proposal_library(id,title,guidance,enabled) values(f,'intro','',true),(g,'main','',true);
  perform scheduler.save_fax_number(r.kind,r.organization_id,'0621234567');
  j:=scheduler.prepare_fax(r.kind,r.organization_id,'0621234567',array[g,f],true,'담당자');
  info:=scheduler.fax_workspace(null,null,j);
  assert info#>>'{job,files,0,title}'='main';
  assert info#>>'{job,files,1,title}'='intro';
  perform scheduler.record_fax(j,'sent');
  begin
    perform scheduler.record_fax(j,'failed');
    raise exception 'duplicate result';
  exception when invalid_parameter_value then null; end;
  assert scheduler.fax_workspace(r.kind,r.organization_id)#>>'{history,0,result}'='sent';
  j:=scheduler.prepare_fax(r.kind,r.organization_id,'0621234567',array[g],false,'');
  update scheduler.fax_jobs set created_at=now()-interval '1 hour' where id=j;
  begin
    perform scheduler.fax_workspace(null,null,j);
    raise exception 'expired QR opened';
  exception when no_data_found then null;end;
end $$;
rollback;
