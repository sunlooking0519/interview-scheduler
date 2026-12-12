set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare
 actor uuid:='00000000-0000-4000-8000-000000000003';
 org uuid; rev uuid; file uuid; options jsonb;
begin
 if has_function_privilege('authenticated','scheduler.reserve_proposal(uuid,text,uuid,uuid,uuid,text,uuid)','execute')
    or has_function_privilege('anon','scheduler.proposal_options(text,uuid)','execute') then raise exception 'bad grants'; end if;
 select source_id, revision into strict org,rev from scheduler.proposal_recipients where email='school@example.org';
 update scheduler.schools set assigned_to=actor where id=org;
 if scheduler.proposal_options('school',org)->'recipients'<>'[]'::jsonb then raise exception 'pending available'; end if;
 perform scheduler.review_proposal_recipient(rev,'approved');
 select id into file from scheduler.proposal_library limit 1;
 if scheduler.proposal_options('school',org)->'files'<>'[]'::jsonb then raise exception 'disabled available'; end if;
 update scheduler.proposal_library set enabled=true where id=file;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 options:=scheduler.proposal_options('school',org);
 rev:=(options#>>'{recipients,0,revision}')::uuid;
 if options#>>'{files,0,title}' is distinct from 'sample' or rev is null then raise exception 'missing options'; end if;
 if scheduler.reserve_proposal(actor,'school',org,rev,file,'sample',gen_random_uuid()) is distinct from 'school@example.org'
 then raise exception 'invalid recipient'; end if;
 if scheduler.reserve_proposal(actor,'school',org,rev,file,'sample',gen_random_uuid()) is not null then raise exception 'duplicate'; end if;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 update scheduler.schools set assigned_to=null where id=org;
 begin
  perform scheduler.reserve_proposal(actor,'school',org,rev,file,'sample',gen_random_uuid());
  raise exception 'unassigned allowed';
 exception when insufficient_privilege then null; end;
 perform scheduler.review_proposal_recipient(rev,'pending');
 begin
  perform scheduler.reserve_proposal(auth.uid(),'school',org,rev,file,'sample',gen_random_uuid());
  raise exception 'revoked allowed';
 exception when no_data_found then null; end;
 update scheduler.sales_contacts set email='sales@example.org' where id=(select id from scheduler.sales_contacts limit 1);
 select organization_id,revision into strict org,rev from scheduler.proposal_recipients where email='sales@example.org';
 perform scheduler.review_proposal_recipient(rev,'approved');
 rev:=(scheduler.proposal_options('sales',org)#>>'{recipients,0,revision}')::uuid;
 if scheduler.reserve_proposal(actor,'sales',org,rev,file,'sample',gen_random_uuid()) is distinct from 'sales@example.org'
 then raise exception 'sales recipient failed'; end if;
end $$;
-- Only actionable pending rows contribute to the administrator badge.
do $$
declare org uuid; rev uuid; baseline bigint; options jsonb;
begin
 baseline:=scheduler.pending_proposal_count();
 select organization_id,revision into strict org,rev from scheduler.proposal_recipients where email='school@example.org';
 perform scheduler.review_proposal_recipient(rev,'rejected');
 if scheduler.pending_proposal_count()<>baseline-1 then raise exception 'rejection count'; end if;
 update scheduler.schools set contact_email='invalid' where id=org;
 if scheduler.pending_proposal_count()<>baseline-1 or
    scheduler.proposal_options('school',org)#>>'{statuses,0,state}' is distinct from 'blocked'
 then raise exception 'blocked address counted'; end if;
 update scheduler.schools set contact_email='new@example.org',assigned_to='00000000-0000-4000-8000-000000000003' where id=org;
 if scheduler.pending_proposal_count()<>baseline then raise exception 'new email missing'; end if;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 options:=scheduler.proposal_options('school',org);
 if options#>>'{statuses,0,state}' is distinct from 'pending' or options->'recipients'<>'[]'::jsonb
 then raise exception 'pending recipient selectable'; end if;
 begin
  perform scheduler.pending_proposal_count();
  raise exception 'instructor read global count';
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 begin
  perform scheduler.proposal_options('school',org);
  raise exception 'another instructor read statuses';
 exception when insufficient_privilege then null; end;
end $$;
