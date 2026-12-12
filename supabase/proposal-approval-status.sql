begin;
create or replace function scheduler.pending_proposal_count()
returns bigint language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
 return (select count(*) from scheduler.proposal_recipients
         where state='pending' and scheduler.recipient_block(email) is null);
end $$;
revoke all on function scheduler.pending_proposal_count() from public,anon;
grant execute on function scheduler.pending_proposal_count() to authenticated;

-- Status rows are informational. Only eligible recipients get a sending revision.
create or replace function scheduler.proposal_options(p_kind text,p_org uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.proposal_scope(auth.uid(),p_kind,p_org) then raise insufficient_privilege; end if;
 return (with contacts as materialized (
   select source_id,revision,contact,email,
     case when scheduler.recipient_block(email) is null then state else 'blocked' end as eligibility
   from scheduler.proposal_recipients where kind=p_kind and organization_id=p_org
 )
 select jsonb_build_object(
  'statuses',coalesce((select jsonb_agg(jsonb_build_object('id',source_id,'contact',contact,'email',email,
    'state',eligibility) order by contact,email) from contacts),'[]'::jsonb),
  'recipients',coalesce((select jsonb_agg(jsonb_build_object('revision',revision,'contact',contact,'email',email)
    order by contact,email) from contacts where eligibility='approved'),'[]'::jsonb),
  'files',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title,'guidance',guidance) order by created_at desc)
    from scheduler.proposal_library where enabled),'[]'::jsonb)));
end $$;
revoke all on function scheduler.proposal_options(text,uuid) from public,anon;
grant execute on function scheduler.proposal_options(text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
