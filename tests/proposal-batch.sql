set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare
 r scheduler.proposal_recipients%rowtype;
 f uuid:=gen_random_uuid();
 t uuid;
 req uuid:=gen_random_uuid();
begin
 if has_function_privilege('authenticated','scheduler.reserve_batch_proposal(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text)','execute')
 or has_function_privilege('anon','scheduler.proposal_batch_options()','execute') then raise exception 'unsafe grants'; end if;
 select * into strict r from scheduler.proposal_recipients where email='sales@example.org';
 insert into scheduler.proposal_library(id,title,guidance,enabled) values(f,'batch','',true);
 select revision into strict t from scheduler.proposal_templates where enabled limit 1;
 if scheduler.reserve_batch_proposal(auth.uid(),r.kind,r.organization_id,r.revision,f,'batch',req,t,'s','b') is distinct from r.email
 then raise exception 'missing reservation'; end if;
 update scheduler.proposal_dispatches set started_at=now()-interval '1 day',status='unknown' where id=req;
 if scheduler.reserve_batch_proposal(auth.uid(),r.kind,r.organization_id,r.revision,f,'batch',gen_random_uuid(),t,'s','b') is not null
 then raise exception 'duplicate'; end if;
 if not exists(select from jsonb_array_elements(scheduler.proposal_batch_options()->'rows') a
 where a->>'revision'=r.revision::text and a->'previous' ? f::text) then raise exception 'missing history'; end if;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 if exists(select from jsonb_array_elements(scheduler.proposal_batch_options()->'rows') a
 where a->>'revision'=r.revision::text) then raise exception 'scope'; end if;
end $$;
