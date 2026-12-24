begin;
-- Return one snapshot so pagination cannot change the confirmed set.
create or replace function scheduler.pending_proposal_recipients(p_query text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(r order by organization,email,revision),'[]'::jsonb)
  from scheduler.list_proposal_recipients() r
  where state='pending' and blocked is null
    and strpos(lower(case when strpos(p_query,'@')>0 then email else organization end),lower(p_query))>0;
$$;

create or replace function scheduler.approve_proposal_recipients(p_revisions uuid[])
returns integer language plpgsql security definer set search_path='' as $$
declare item uuid; approved_count integer := 0;
begin
  if not scheduler.can_read_work_transfers() then raise insufficient_privilege; end if;
  for item in
    select revision from scheduler.proposal_recipients
    where revision=any(p_revisions) and state='pending'
      and scheduler.recipient_block(email) is null
    order by revision for update
  loop
    perform scheduler.review_proposal_recipient(item,'approved');
    approved_count := approved_count + 1;
  end loop;
  return approved_count;
end $$;
revoke all on function scheduler.pending_proposal_recipients(text), scheduler.approve_proposal_recipients(uuid[]) from public,anon;
grant execute on function scheduler.pending_proposal_recipients(text), scheduler.approve_proposal_recipients(uuid[]) to authenticated;
notify pgrst,'reload schema';
commit;
