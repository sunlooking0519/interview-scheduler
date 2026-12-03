-- 운영 Supabase SQL Editor에서 전체 실행합니다. 실행만으로 기존 영업 데이터는 변경되지 않습니다.
begin;

-- 엑셀에서 새 기록만 반영할 때, 반응을 입력하지 않은 기관의 값을 임의로 '보통'으로 만들지 않습니다.
alter table scheduler.sales_activities alter column reaction drop not null;

create table if not exists scheduler.sales_excel_imports (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id),
  file_digest text not null,
  applied_count integer not null,
  created_at timestamptz not null default now(),
  unique (owner_user_id, file_digest)
);
alter table scheduler.sales_excel_imports enable row level security;
revoke all on scheduler.sales_excel_imports from anon, authenticated;
grant select, insert on scheduler.sales_excel_imports to service_role;

create or replace function scheduler.apply_sales_excel_import(p_digest text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_row jsonb;
  v_contact jsonb;
  v_org scheduler.sales_organizations%rowtype;
  v_person scheduler.sales_contacts%rowtype;
  v_last_activity timestamptz;
  v_expected_activity text;
  v_changes jsonb;
  v_state jsonb;
  v_summary text;
  v_type text;
  v_count integer := 0;
  v_prior integer;
  v_key text;
  v_value text;
begin
  if v_user is null or (auth.jwt()->'app_metadata'->>'role') not in ('admin', 'super_admin', 'instructor')
    then raise exception 'Sales staff required' using errcode = '42501'; end if;
  if p_digest !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_rows) <> 'array'
    or jsonb_array_length(p_rows) > 2000 then
    raise exception 'Invalid import' using errcode = '22023';
  end if;
  select applied_count into v_prior from scheduler.sales_excel_imports
    where owner_user_id = v_user and file_digest = p_digest;
  if found then return v_prior; end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    select * into v_org from scheduler.sales_organizations
      where id = (v_row->>'organizationId')::uuid and created_by = v_user for update;
    if not found then raise exception 'Institution ownership changed' using errcode = '42501'; end if;
    if v_org.updated_at is distinct from (v_row->>'expectedUpdatedAt')::timestamptz then
      raise exception 'Institution changed after preview' using errcode = '40001';
    end if;
    select max(greatest(a.created_at, coalesce(a.edited_at, a.created_at))) into v_last_activity
      from scheduler.sales_activities a where a.organization_id = v_org.id;
    v_expected_activity := v_row->>'expectedActivityAt';
    if v_last_activity is distinct from nullif(v_expected_activity, '')::timestamptz then
      raise exception 'Activity changed after preview' using errcode = '40001';
    end if;
    v_changes := v_row->'changes';
    v_state := v_row->'state';
    if jsonb_typeof(v_changes) <> 'object' or jsonb_typeof(v_state) <> 'object'
      then raise exception 'Invalid institution change' using errcode = '22023'; end if;
    for v_key, v_value in select key, value from jsonb_each_text(v_changes) loop
      if v_key not in ('organization','region','visitDate','updatedDate','proposalStatus','reaction','contactMethod')
        then raise exception 'Unsupported column' using errcode = '22023'; end if;
      if length(v_value) > 200 then raise exception 'Value too long' using errcode = '22023'; end if;
    end loop;
    if v_changes ? 'organization' then
      update scheduler.sales_organizations set name = trim(v_changes->>'organization') where id = v_org.id;
    end if;
    if v_changes ? 'region' then
      update scheduler.sales_organizations set region = trim(v_changes->>'region') where id = v_org.id;
    end if;

    for v_contact in select value from jsonb_array_elements(coalesce(v_row->'contacts','[]'::jsonb)) loop
      if v_contact->>'id' is null then
        if length(trim(coalesce(v_contact->'changes'->>'name',''))) not between 1 and 120
          then raise exception 'New contact needs a name' using errcode = '22023'; end if;
        insert into scheduler.sales_contacts (organization_id, name, phone, mobile, email)
          values (v_org.id, trim(v_contact->'changes'->>'name'),
            nullif(v_contact->'changes'->>'phone',''), nullif(v_contact->'changes'->>'mobile',''),
            nullif(v_contact->'changes'->>'email',''));
        continue;
      end if;
      select * into v_person from scheduler.sales_contacts
        where id = (v_contact->>'id')::uuid and organization_id = v_org.id for update;
      if not found then raise exception 'Contact changed after preview' using errcode = '40001'; end if;
      for v_key, v_value in select key, value from jsonb_each_text(v_contact->'changes') loop
        if v_key not in ('name','phone','mobile','email') or length(v_value) > 200
          then raise exception 'Invalid contact field' using errcode = '22023'; end if;
        if coalesce(to_jsonb(v_person)->>v_key,'') is distinct from coalesce(v_contact->'before'->>v_key,'')
          then raise exception 'Contact changed after preview' using errcode = '40001'; end if;
      end loop;
      update scheduler.sales_contacts set
        name = coalesce(v_contact->'changes'->>'name', name),
        phone = coalesce(v_contact->'changes'->>'phone', phone),
        mobile = coalesce(v_contact->'changes'->>'mobile', mobile),
        email = coalesce(v_contact->'changes'->>'email', email)
      where id = v_person.id;
    end loop;

    v_summary := nullif(trim(coalesce(v_row->>'note','')), '');
    if v_summary is null and (v_changes <> '{}'::jsonb
      or jsonb_array_length(coalesce(v_row->'contacts','[]'::jsonb)) > 0) then
      v_summary := '상태 변경 · 엑셀에서 기관 정보를 갱신함';
    end if;
    if v_summary is not null then
      if length(v_summary) > 5000 then raise exception 'Note too long' using errcode = '22023'; end if;
      v_type := case when v_changes ? 'visitDate' then 'visit' else 'note' end;
      if v_state->>'proposalStatus' not in ('not_submitted','planned','submitted') and v_state->>'proposalStatus' is not null
        then raise exception 'Invalid proposal status' using errcode = '22023'; end if;
      if v_state->>'reaction' not in ('interested','reviewing','waiting','neutral','no_budget','not_interested','no_response') and v_state->>'reaction' is not null
        then raise exception 'Invalid reaction' using errcode = '22023'; end if;
      insert into scheduler.sales_activities (
        organization_id, activity_type, reaction, summary, occurred_at, created_by,
        visit_region, proposal_status, contact_method, management_updated_on
      ) values (
        v_org.id, v_type, v_state->>'reaction', v_summary,
        case when v_type = 'visit' then ((v_state->>'visitDate')::date::timestamp + interval '12 hours') at time zone 'Asia/Seoul' else now() end,
        v_user, nullif(v_state->>'region',''), nullif(v_state->>'proposalStatus',''),
        nullif(v_state->>'contactMethod',''), (v_state->>'updateDate')::date
      );
      if v_type = 'visit' then
        update scheduler.sales_organizations set last_contact_at = greatest(
          coalesce(last_contact_at, '-infinity'::timestamptz),
          ((v_state->>'visitDate')::date::timestamp + interval '12 hours') at time zone 'Asia/Seoul'
        ) where id = v_org.id;
      end if;
      if v_state->>'proposalStatus' = 'submitted' then
        update scheduler.sales_organizations set stage = 'proposal'
        where id = v_org.id and stage in ('lead','contacted','meeting');
      end if;
    end if;
    v_count := v_count + 1;
  end loop;
  insert into scheduler.sales_excel_imports (owner_user_id, file_digest, applied_count)
    values (v_user, p_digest, v_count);
  return v_count;
end;
$$;

revoke all on function scheduler.apply_sales_excel_import(text,jsonb) from public, anon;
grant execute on function scheduler.apply_sales_excel_import(text,jsonb) to authenticated;
commit;
notify pgrst, 'reload schema';
