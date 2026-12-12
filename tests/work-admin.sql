set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
do $$
declare
  manager uuid := auth.uid();
  owner_id uuid;
  school uuid;
  receipt uuid;
begin
  select id,assigned_to into strict school,owner_id from scheduler.schools where assigned_to is not null limit 1;
  begin
    perform scheduler.transfer_schools(owner_id,manager,array[school],'관리자 인수');
    raise exception 'unlisted admin accepted';
  exception when invalid_parameter_value then null; end;
  update auth.users set raw_app_meta_data=raw_app_meta_data||'{"handles_work":true}'::jsonb where id=manager;
  receipt := scheduler.transfer_schools(owner_id,manager,array[school],'관리자 인수');
  if (scheduler.verify_work_transfer(receipt)->>'active') is distinct from 'true'
    then raise exception 'inactive admin recipient'; end if;
  perform scheduler.transfer_schools(manager,owner_id,array[school],'관리자 인계');
  if not exists(select from scheduler.schools where id=school and assigned_to=owner_id)
    then raise exception 'admin handover failed'; end if;
  if scheduler.assign_schools(array[school],null) <> 1 then raise exception 'unassignment failed'; end if;
end $$;
