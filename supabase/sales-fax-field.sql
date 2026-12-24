-- Apply after proposal-fax.sql. Mirror the school_fax computed field.
begin;
create or replace function scheduler.sales_fax(o scheduler.sales_organizations)
returns text language sql stable security definer set search_path='' as $$
  select f.number from scheduler.fax_numbers f
  where f.kind='sales' and f.org=o.id and scheduler.active_transfer_staff()
    and scheduler.proposal_scope(auth.uid(),'sales',o.id)
$$;
revoke all on function scheduler.sales_fax(scheduler.sales_organizations) from public,anon;
grant execute on function scheduler.sales_fax(scheduler.sales_organizations) to authenticated;
notify pgrst, 'reload schema';
commit;
