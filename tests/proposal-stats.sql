set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare src uuid:='00000000-0000-4000-8000-000000000003';
 dst uuid:='00000000-0000-4000-8000-000000000002';
 admin_id uuid:=auth.uid(); d scheduler.proposal_dispatches%rowtype; totals jsonb; k text;
begin
 select x into strict totals from jsonb_array_elements(scheduler.proposal_stats(null,null,null)) x where x->>'section'='all';
 if (totals->>'attempts')::int<>(select count(*) from scheduler.proposal_dispatches)
 or (totals->>'replies')::int<>1 or (totals->>'open')::int<>(select count(*)-1 from scheduler.proposal_dispatches where status='accepted')
 then raise exception 'bad counters %',totals; end if;
 if scheduler.proposal_stats('2000-01-01','2000-01-02','school')->0->>'attempts'<>'0' then raise exception 'date filter'; end if;
 foreach k in array array['school','sales'] loop
 select * into strict d from scheduler.proposal_dispatches where kind=k and status='accepted' and title='history' limit 1;
 if k='school' then perform scheduler.transfer_schools(src,dst,array[d.organization_id],'test');
 else perform scheduler.transfer_sales_organizations(src,dst,array[d.organization_id],'test'); end if;
 perform set_config('request.jwt.claim.sub',src::text,true);
 if exists(select from jsonb_array_elements(scheduler.proposal_followup_list()) a where a->>'id'=d.id::text)
 then raise exception 'old access %',k; end if;
 begin
 perform scheduler.proposal_stats(null,null,null);
 raise exception 'unauthorized stats';
 exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claim.sub',dst::text,true);
 if not exists(select from jsonb_array_elements(scheduler.proposal_followup_list()) a where a->>'id'=d.id::text)
 then raise exception 'missing transfer %',k; end if;
 perform set_config('request.jwt.claim.sub',admin_id::text,true);
 if not exists(select from scheduler.proposal_dispatches where id=d.id and actor=src)
 then raise exception 'actor overwritten'; end if;
 end loop;
end $$;
do $$
declare src uuid:='00000000-0000-4000-8000-000000000002';
 dst uuid:='00000000-0000-4000-8000-000000000003';
 a uuid; b uuid:=gen_random_uuid(); pair jsonb; dispatch uuid;
begin
 select organization_id,id into strict a,dispatch from scheduler.proposal_dispatches where kind='sales' and status='accepted' limit 1;
 perform set_config('request.jwt.claim.sub',dst::text,true);
 insert into scheduler.sales_organizations(id,name,kind,created_by,workspace_id)
 select b,name,kind,dst,(select id from scheduler.sales_workspaces where owner_user_id=dst) from scheduler.sales_organizations where id=a;
 perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 pair:=scheduler.preview_sales_conflicts(src,dst,array[a])->0;
 perform scheduler.merge_sales_pair(src,dst,a,b,pair->>'version','target','source','test');
 if not exists(select from scheduler.proposal_dispatches where id=dispatch and original_org=a and organization_id=b)
 then raise exception 'dispatch not merged'; end if;
end $$;
