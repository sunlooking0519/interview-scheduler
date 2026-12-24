begin;
set local lock_timeout='5s';
create or replace function scheduler.proposal_batch_options()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.active_transfer_staff() then raise insufficient_privilege; end if;
 return jsonb_build_object(
 'files',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title,'guidance',guidance,
     'bytes',(select (o.metadata->>'size')::bigint from storage.objects o
       where o.bucket_id='private-proposals' and o.name=f.id::text||'.pdf')) order by created_at desc)
   from scheduler.proposal_library f where enabled),'[]'::jsonb),
 'templates',coalesce((select jsonb_agg(jsonb_build_object('revision',revision,'name',name,
   'subject',subject,'body',body,'card',card,'card2',card2,'prefer_second',prefer_second) order by name,id) from scheduler.proposal_templates where enabled),'[]'::jsonb),
 'rows',coalesce((select jsonb_agg(jsonb_build_object(
   'revision',r.revision,'org',r.organization_id,'kind',r.kind,'level',s.level,'organization',coalesce(s.name,o.name),
   'email',r.email,'contact',r.contact,'state',case when scheduler.recipient_block(r.email) is null then r.state else 'blocked' end,
   'previous',array(select distinct d.proposal_id from scheduler.proposal_dispatches d
     join scheduler.proposal_library f on f.id=d.proposal_id and f.enabled
     where lower(d.email)=lower(r.email) and d.status<>'failed'))
   order by coalesce(s.name,o.name),r.kind,r.email,r.revision)
   from scheduler.proposal_recipients r
   left join scheduler.schools s on r.kind='school' and s.id=r.organization_id
   left join scheduler.sales_organizations o on r.kind='sales' and o.id=r.organization_id
   where scheduler.proposal_scope(auth.uid(),r.kind,r.organization_id)),'[]'::jsonb));
end $$;
revoke all on function scheduler.proposal_batch_options() from public,anon;
grant execute on function scheduler.proposal_batch_options() to authenticated;

create or replace function scheduler.reserve_batch_proposal(p_actor uuid,p_kind text,p_org uuid,
 p_revision uuid,p_file uuid,p_title text,p_request uuid,p_template uuid,p_subject text,p_body text)
returns text language plpgsql security definer set search_path='' as $$
declare address text;
begin
 select email into strict address from scheduler.proposal_recipients
 where kind=p_kind and organization_id=p_org and revision=p_revision and state='approved' for share;
 -- Serialize with individual reservations, including concurrent requests from other staff.
 perform pg_advisory_xact_lock(hashtextextended(lower(address),0));
 if exists(select from scheduler.proposal_dispatches where lower(email)=lower(address)
    and proposal_id=p_file and status<>'failed') then return null; end if;
 return scheduler.reserve_template_proposal(p_actor,p_kind,p_org,p_revision,p_file,p_title,p_request,p_template,p_subject,p_body);
end $$;
revoke all on function scheduler.reserve_batch_proposal(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function scheduler.reserve_batch_proposal(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
