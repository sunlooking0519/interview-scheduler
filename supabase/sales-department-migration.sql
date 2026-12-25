begin;
create or replace function scheduler.move_sales_contact(p_source uuid, p_contact uuid, p_department text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  src scheduler.sales_organizations%rowtype;
  dest uuid;
  dept text := btrim(regexp_replace(p_department, '[[:space:]]+', ' ', 'g'));
  full_name text;
begin
  select * into strict src from scheduler.sales_organizations where id = p_source and workspace_id = scheduler.current_sales_workspace_id() for update;
  perform 1 from scheduler.sales_contacts where id = p_contact and organization_id = p_source for update;
  if not found or dept is null or length(dept) not between 1 and 100 or strpos(dept, ' · ') > 0 then
    raise exception 'Invalid contact or department';
  end if;
  full_name := split_part(src.name, ' · ', 1) || ' · ' || dept;
  insert into scheduler.sales_organizations(name, kind, website, address, created_by)
  values (full_name, src.kind, src.website, src.address, auth.uid())
  on conflict do nothing returning id into dest;
  if dest is null then
    dest := scheduler.find_sales_organization(full_name);
  end if;
  if dest is null or dest = p_source then raise exception 'Invalid destination'; end if;
  update scheduler.sales_organizations set next_contact_id = null where id = p_source and next_contact_id = p_contact;
  update scheduler.sales_contacts set organization_id = dest where id = p_contact and organization_id = p_source;
  update scheduler.sales_business_cards set organization_id = dest where contact_id = p_contact and organization_id = p_source;
  update scheduler.sales_meetings set organization_id = dest where contact_id = p_contact and organization_id = p_source;
  update scheduler.sales_organizations set next_contact_id = p_contact where id = dest and next_contact_id is null;
  return dest;
end;
$$;
revoke all on function scheduler.move_sales_contact(uuid, uuid, text) from public;
grant execute on function scheduler.move_sales_contact(uuid, uuid, text) to authenticated;
commit;
notify pgrst, 'reload schema';
