insert into storage.objects(bucket_id,name) values ('private-proposals','test.pdf');
insert into scheduler.sales_proposals(organization_id,title,body)
select id,'private test','secret' from scheduler.sales_organizations limit 1;
set role authenticated;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
insert into scheduler.proposal_library(id,title,guidance) values(gen_random_uuid(),'sample','guide');
do $$
begin
  if not exists(select from scheduler.proposal_library where not enabled)
    or not exists(select from scheduler.sales_proposals where body='secret')
    then raise exception 'admin cannot read proposals'; end if;
end $$;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
do $$
begin
  if exists(select from scheduler.proposal_library)
    or exists(select from scheduler.sales_proposals)
    or exists(select from scheduler.sales_proposal_versions)
    or exists(select from storage.objects where bucket_id='private-proposals')
    then raise exception 'instructor read private proposal'; end if;
  begin
    insert into scheduler.proposal_library(id,title,guidance) values(gen_random_uuid(),'sample','guide');
    raise exception 'unauthorized insert';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
