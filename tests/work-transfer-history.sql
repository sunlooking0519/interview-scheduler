-- Isolated PostgreSQL test database only. Run after the migration and fixture setup.
do $$
declare
  src uuid := '00000000-0000-4000-8000-000000000002';
  dst uuid := '00000000-0000-4000-8000-000000000003';
  items jsonb := '[{"entity_type":"school","entity_id":"A","entity_name":"학교 A"},
                   {"entity_type":"sales_organization","entity_id":"B","entity_name":"기관 B"}]';
  failed uuid;
  completed uuid;
begin
  failed := scheduler.record_work_transfer(src,dst,'퇴사',items,'인계 메모','CONFLICT');
  completed := scheduler.record_work_transfer(src,dst,'퇴사',items,null,null,failed);
  if not exists (select 1 from scheduler.work_transfers where id = completed and retry_of = failed
      and status = 'completed' and item_count = 2 and transferred_by = auth.uid() and from_name = '인계자')
    then raise exception 'missing retry'; end if;
  begin
    perform scheduler.record_work_transfer(src,dst,'퇴사',items || items);
    raise exception 'duplicates accepted';
  exception when unique_violation then null; end;
  begin
    perform scheduler.record_work_transfer(src,src,'퇴사',items);
    raise exception 'self transfer accepted';
  exception when check_violation then null; end;
  begin
    perform scheduler.record_work_transfer(src,dst,'퇴사','[]');
    raise exception 'empty accepted';
  exception when check_violation then null; end;
  begin
    perform scheduler.record_work_transfer(src,dst,'퇴사',items - 0,null,null,failed);
    raise exception 'wrong items accepted';
  exception when raise_exception then
    if sqlerrm <> 'retry targets changed' then raise; end if;
  end;
  begin
    perform scheduler.record_work_transfer(src,dst,'퇴사',items,null,null,completed);
    raise exception 'completed retry accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid retry' then raise; end if;
  end;
end;
$$;
set role authenticated;
do $$
begin
  if (select count(*) from scheduler.work_transfers) <> 2
    or (select count(*) from scheduler.work_transfer_items) <> 4 then raise exception 'history or rollback mismatch'; end if;
  if has_function_privilege(current_user,'scheduler.record_work_transfer(uuid,uuid,text,jsonb,text,text,uuid)','execute')
    or has_table_privilege(current_user,'scheduler.work_transfers','insert,update,delete')
    or has_table_privilege(current_user,'scheduler.work_transfer_items','insert,update,delete')
    then raise exception 'client write access'; end if;
end;
$$;
set request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';
do $$
begin
  if exists(select from scheduler.work_transfers) or exists(select from scheduler.work_transfer_items)
    then raise exception 'instructor can see history'; end if;
end;
$$;
reset role;
