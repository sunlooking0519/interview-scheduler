-- Source 2 registered three organizations; all are now with 3, including a merge.
set role authenticated;
do $$
declare
  org uuid:='10000000-0000-4000-8000-000000000001';
  original uuid:='00000000-0000-4000-8000-000000000002';
  recipient uuid:=auth.uid();
  report jsonb;
  metrics jsonb;
begin
  begin
    perform scheduler.instructor_performance();
    raise exception 'instructor saw staff report';
  exception when insufficient_privilege then null; end;
  if has_function_privilege('anon','scheduler.instructor_performance(date,date)','execute')
    or has_table_privilege('authenticated','scheduler.staff_sales_events','insert,select,update,delete')
    then raise exception 'invalid access'; end if;
  insert into scheduler.sales_business_cards(organization_id,image_path) values(org,'stats-test');
  update scheduler.sales_organizations set stage='won' where id=org;
  update scheduler.sales_organizations set stage='lead' where id=org;
  update scheduler.sales_organizations set stage='won' where id=org;
  insert into scheduler.sales_activities(organization_id,created_by,activity_type,contact_method,summary,occurred_at)
    values(org,recipient,'visit','call','통화','2025-01-01 15:00+00'),
          (org,recipient,'visit','visit','상태 변경 · 단순 변경','2025-01-01 16:00+00');
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  report:=scheduler.instructor_performance();
  select v->'counts' into strict metrics from jsonb_array_elements(report->'rows') v where v->>'id'=original::text;
  if not (metrics @> '{"registered":3,"school":3,"call":3}') or metrics ?| array['organizations','card','won']
    then raise exception 'original attribution %',metrics; end if;
  select v->'counts' into strict metrics from jsonb_array_elements(report->'rows') v where v->>'id'=recipient::text;
  if not (metrics @> '{"registered":1,"organizations":3,"card":1,"won":1,"upcoming":2}')
    then raise exception 'recipient attribution %',metrics; end if;
  report:=scheduler.instructor_performance('2025-01-02','2025-01-02');
  select v->'counts' into strict metrics from jsonb_array_elements(report->'rows') v where v->>'id'=recipient::text;
  if not (metrics @> '{"call":1,"organizations":3}') or metrics ?| array['visit','card','won']
    then raise exception 'KST range or contact method %',metrics; end if;
  begin
    perform scheduler.instructor_performance('2025-01-05','2025-01-02');
    raise exception 'bad range';
  exception when invalid_parameter_value then null; end;
end $$;
reset role;
