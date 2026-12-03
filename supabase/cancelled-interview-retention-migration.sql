-- 운영 Supabase SQL Editor에서 전체 실행합니다.
-- 취소된 예약만 30일 보관한 뒤 서버 전용 함수가 소량씩 삭제할 수 있게 합니다.
-- 기존 취소 건의 실제 취소 시각은 알 수 없으므로 이 마이그레이션 적용 시각부터 30일을 셉니다.
begin;

alter table scheduler.interviews
  add column if not exists cancelled_at timestamptz;

create or replace function scheduler.stamp_interview_cancellation()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'cancelled' then
    if tg_op = 'INSERT' then
      new.cancelled_at := now();
    elsif old.status is distinct from 'cancelled' then
      new.cancelled_at := now();
    else
      new.cancelled_at := coalesce(old.cancelled_at, now());
    end if;
  else
    new.cancelled_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists stamp_interview_cancellation on scheduler.interviews;
create trigger stamp_interview_cancellation
before insert or update of status on scheduler.interviews
for each row execute function scheduler.stamp_interview_cancellation();

update scheduler.interviews
set cancelled_at = now()
where status = 'cancelled' and cancelled_at is null;

create index if not exists interviews_cancelled_retention_idx
  on scheduler.interviews (cancelled_at, id)
  where status = 'cancelled' and hired_at is null;

create table if not exists scheduler.interview_retention_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  status text not null check (status in ('completed', 'failed')),
  deleted_count integer not null default 0,
  resumes_removed_count integer not null default 0,
  files_pending_count integer not null default 0
);
alter table scheduler.interview_retention_runs enable row level security;
revoke all on scheduler.interview_retention_runs from anon, authenticated;
grant select, insert on scheduler.interview_retention_runs to service_role;
grant usage on sequence scheduler.interview_retention_runs_id_seq to service_role;

-- 취소 건 삭제 권한과 함수 실행 권한은 서버 전용 키에만 줍니다.
grant delete on scheduler.interviews to service_role;

create or replace function scheduler.purge_expired_cancelled_interviews(p_limit integer default 50)
returns table (reservation_id bigint, resume_url text)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  return query
    with eligible as (
      select i.id
      from scheduler.interviews i
      where i.status = 'cancelled'
        and i.hired_at is null
        and i.cancelled_at <= now() - interval '30 days'
        and not exists (
          select 1 from scheduler.google_calendar_jobs j
          where j.reservation_id = i.id
        )
      order by i.cancelled_at, i.id
      limit least(greatest(coalesce(p_limit, 50), 1), 50)
      for update of i skip locked
    ), removed as (
      delete from scheduler.interviews i
      using eligible e
      where i.id = e.id
      returning i.id, i.resume_url
    )
    select r.id, r.resume_url from removed r;
end;
$$;

revoke all on function scheduler.purge_expired_cancelled_interviews(integer) from public, anon, authenticated;
grant execute on function scheduler.purge_expired_cancelled_interviews(integer) to service_role;

commit;

-- 설치 확인(읽기 전용):
-- select to_regprocedure('scheduler.purge_expired_cancelled_interviews(integer)') as purge_function,
--        count(*) filter (where status = 'cancelled' and cancelled_at is null) as unstamped_cancellations
-- from scheduler.interviews;
