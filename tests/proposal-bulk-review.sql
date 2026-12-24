-- Run in the test database with the same administrator as proposal-batch.sql.
begin;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare ids uuid[]; org uuid:=gen_random_uuid();
begin
  assert not has_function_privilege('anon','scheduler.approve_proposal_recipients(uuid[])','execute');
  insert into scheduler.proposal_recipients(kind,source_id,organization_id,email)
  select 'school',gen_random_uuid(),org,case when n=0 then 'bad' else n||'@bulk.example.org' end
  from generate_series(0,30) n;
  assert jsonb_array_length(scheduler.pending_proposal_recipients('@bulk.example.org'))=30;
  assert jsonb_array_length(scheduler.pending_proposal_recipients('30@BULK'))=1;
  select array_agg(revision) into ids from scheduler.proposal_recipients where organization_id=org;
  update scheduler.proposal_recipients set revision=gen_random_uuid() where organization_id=org and email='1@bulk.example.org';
  update scheduler.proposal_recipients set state='rejected' where organization_id=org and email='2@bulk.example.org';
  assert scheduler.approve_proposal_recipients(ids||ids)=28;
  assert scheduler.approve_proposal_recipients(ids)=0;
  assert (select count(*) from scheduler.proposal_reviews where organization_id=org)=28;
  assert jsonb_array_length(scheduler.pending_proposal_recipients('@bulk.example.org'))=1;
end $$;
rollback;
