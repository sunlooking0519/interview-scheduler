-- Apply after interview-work-transfer. Only admins explicitly opted in via
-- protected app_metadata can be transfer participants. Preserve existing locks,
-- operator checks, ban checks, grants and receipt verification.
begin;
do $migration$
declare
  fn record;
  body text;
  total int := 0;
  predicate text := $p$(raw_app_meta_data->>'role' in ('admin','super_admin') and raw_app_meta_data->'handles_work'='true'::jsonb)$p$;
  recipient text := $p$(raw_app_meta_data->>'role'='instructor' or $p$ || predicate || ')';
  sender text := $p$(raw_app_meta_data->>'role' in ('instructor','on_leave','resigned') or $p$ || predicate || ')';
begin
  for fn in select proname,pg_get_functiondef(oid) as definition from pg_proc
    where pronamespace='scheduler'::regnamespace and proname in
    ('transfer_schools','transfer_sales_organizations','preview_sales_conflicts',
     'preview_interview_transfer','transfer_interviews','verify_work_transfer')
  loop
    total := total+1;
    body := fn.definition;
    if position(recipient in body)=0 then
      body := replace(body,$p$raw_app_meta_data->>'role' = 'instructor'$p$,recipient);
      if position(recipient in body)=0 then
        body := replace(body,$p$raw_app_meta_data->>'role'='instructor'$p$,recipient);
      end if;
      body := replace(body,$p$raw_app_meta_data->>'role' in ('instructor','on_leave','resigned')$p$,sender);
      if position(sender in body)=0 then
        body := replace(body,$p$raw_app_meta_data->>'role' in ('resigned','on_leave','instructor')$p$,sender);
      end if;
    end if;
    if position(recipient in body)=0 or (fn.proname <> 'verify_work_transfer' and position(sender in body)=0)
      then raise exception 'Unexpected role checks in %',fn.proname; end if;
    if body <> fn.definition then execute body; end if;
  end loop;
  if total <> 6 then raise exception 'Unexpected transfer function count %',total; end if;
end;
$migration$;
create or replace function scheduler.validate_school_assignee()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.assigned_to is not null and new.assigned_to is distinct from old.assigned_to
    and not exists(select from auth.users where id=new.assigned_to
      and (banned_until is null or banned_until<=now())
      and (raw_app_meta_data->>'role'='instructor' or
        (raw_app_meta_data->>'role' in ('admin','super_admin') and raw_app_meta_data->'handles_work'='true'::jsonb)))
  then raise invalid_parameter_value; end if;
  return new;
end;
$$;
commit;
