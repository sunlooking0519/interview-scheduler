set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare d uuid; v bigint;
begin
 select id into strict d from scheduler.proposal_dispatches where kind='sales' and status='accepted' limit 1;
 if exists(select from jsonb_array_elements(scheduler.proposal_followup_list()) a
 join scheduler.proposal_dispatches x on x.id=(a->>'id')::uuid
 where x.status<>'accepted' or (a->>'due')::date<>(x.started_at at time zone 'Asia/Seoul')::date+3)
 then raise exception 'wrong queue'; end if;
 perform scheduler.save_proposal_followup(d,0,true,current_date,'reply');
 select id into strict v from scheduler.proposal_followups where dispatch_id=d;
 begin
 perform scheduler.save_proposal_followup(d,0,false,null,'old');
 raise exception 'stale update';
 exception when serialization_failure then null; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
 if exists(select from jsonb_array_elements(scheduler.proposal_followup_list()) a where a->>'id'=d::text)
 then raise exception 'unassigned read'; end if;
 begin
 perform scheduler.save_proposal_followup(d,v,true,null,'wrong user');
 raise exception 'unassigned write';
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
 begin
 perform scheduler.save_proposal_followup(d,v,false,null,'override');
 raise exception 'reply override';
 exception when insufficient_privilege then null; end;
 perform scheduler.save_proposal_followup(d,v,true,null,'done');
 if not exists(select from jsonb_array_elements(scheduler.proposal_followup_list()) a where a->>'id'=d::text
 and a->>'due' is null and jsonb_array_length(a->'records')=2 and a->>'replied'='true')
 then raise exception 'missing history'; end if;
end $$;
