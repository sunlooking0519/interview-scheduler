-- Minimal prerequisites for the existing instructor ownership migration.
create table scheduler.interviews (
  id bigint primary key, name text, phone text, interview_date text, interview_time text,
  status text, hired_at timestamptz, hired_by uuid, resume_url text
);
alter table scheduler.interviews enable row level security;
grant select on scheduler.interviews to authenticated;
create table scheduler.interview_time_slots(interview_date date, interview_time text, enabled boolean);
create table scheduler.google_calendar_jobs(reservation_id bigint primary key, version int, last_error text, updated_at timestamptz);
