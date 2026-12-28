begin;
create table if not exists scheduler.proposal_bounces(
 dispatch_id uuid primary key references scheduler.proposal_dispatches(id) on delete cascade,
 email text not null, reason text not null check(reason in ('invalid','review')),
 collected_at timestamptz not null default now()
);
create index if not exists bounce_invalid_address on scheduler.proposal_bounces(lower(email)) where reason='invalid';
create table if not exists scheduler.bounce_sync(
 id int primary key check(id=1), validity text, last_uid bigint default 0,
 checked_at timestamptz, result text, matched int default 0, unmatched int default 0
);
insert into scheduler.bounce_sync(id) values(1) on conflict do nothing;
alter table scheduler.proposal_bounces enable row level security;
alter table scheduler.bounce_sync enable row level security;
revoke all on scheduler.proposal_bounces,scheduler.bounce_sync from public,anon,authenticated;
grant select,update on scheduler.bounce_sync to service_role;

create or replace function scheduler.collect_bounce(p_email text,p_subject text,p_sent timestamptz,p_reason text)
returns text language plpgsql security definer set search_path='' as $$
declare
 d scheduler.proposal_dispatches%rowtype;
 s scheduler.schools%rowtype;
 stamp text;
 memo text;
begin
 begin
  select * into strict d from scheduler.proposal_dispatches
  where status='accepted' and kind='school' and lower(email)=lower(p_email)
    and regexp_replace(trim(mail_subject),'[[:space:]]+',' ','g')=p_subject
    and started_at>=p_sent-interval '1 minute' and started_at<p_sent+interval '1 minute';
 exception when no_data_found or too_many_rows then return 'unmatched';
 end;
 insert into scheduler.proposal_bounces(dispatch_id,email,reason) values(d.id,d.email,p_reason)
 on conflict do nothing;
 if not found then return 'duplicate'; end if;
 if p_reason='invalid' then
  select * into s from scheduler.schools where id=d.organization_id for update;
  stamp:=to_char(d.started_at at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI');
  if lower(trim(s.contact_email))=lower(d.email) and not exists(
    select from scheduler.school_contact_history h where h.school_id=s.id
    and strpos(h.new_note,d.email)>0 and strpos(h.new_note,stamp)>0 and strpos(h.new_note,'5.1.1')>0
  ) then
   memo:='[이메일 주소 재확인 필요] '||stamp||' 제안서 반송 · '||d.email||' · 5.1.1 수신 계정 없음 또는 휴면 가능성. 학교에 이메일 주소를 확인해 주세요.';
   update scheduler.schools set notes=concat_ws(E'\n\n',nullif(notes,''),memo),updated_at=now() where id=s.id;
   insert into scheduler.school_contact_history(school_id,recorded_by,contact_date,update_date,contact_name,contact_email,contact_phone,contact_method,proposal_status,reaction,new_note,change_summary)
   values(s.id,d.actor,s.contact_date,s.management_updated_on,s.contact_name,s.contact_email,s.contact_phone,s.contact_method,s.proposal_status,s.reaction,memo,'네이버 반송 자동 수집 · 수신 주소 재확인 필요');
  end if;
 end if;
 return 'matched';
end $$;
revoke all on function scheduler.collect_bounce(text,text,timestamptz,text) from public,anon,authenticated;
grant execute on function scheduler.collect_bounce(text,text,timestamptz,text) to service_role;
CREATE OR REPLACE FUNCTION scheduler.proposal_history(p_kind text DEFAULT NULL::text, p_org uuid DEFAULT NULL::uuid)
 RETURNS TABLE(id uuid, kind text, organization_id uuid, organization_name text, actor_name text, contact_name text, email text, title text, mail_subject text, mail_body text, started_at timestamp with time zone, status text, logged boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare admin_access boolean:=scheduler.can_read_work_transfers();
begin
 if not admin_access and (p_org is null or p_kind is null or not scheduler.proposal_scope(auth.uid(),p_kind,p_org))
 then raise insufficient_privilege; end if;
 return query select d.id,d.kind,d.organization_id,d.organization_name,d.actor_name,d.contact_name,
 d.email,concat_ws(' · ',d.title,array_to_string(d.extra_titles,' · ')),d.mail_subject,case when admin_access then d.mail_body end,d.started_at,
 case when b.reason='invalid' then 'bounced' when b.reason='review' then 'review' when d.status='sending' and d.started_at<now()-interval '5 minutes' then 'unknown' else d.status end,
 d.activity_id is not null
 from scheduler.proposal_dispatches d left join scheduler.proposal_bounces b on b.dispatch_id=d.id where (p_kind is null or d.kind=p_kind) and (p_org is null or d.organization_id=p_org);
end $function$;
CREATE OR REPLACE FUNCTION scheduler.recipient_block(address text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select case when length(address)>254 or length(split_part(address,'@',1))>64
   or address !~ '^[A-Za-z0-9_%+-]+([.][A-Za-z0-9_%+-]+)*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*[.][a-zA-Z]{2,63}$'
   then 'invalid'
   when lower(address)='raccoon08@naver.com' or exists(select from auth.users u where lower(u.email)=lower(address))
   then 'internal' when exists(select from scheduler.proposal_bounces b where lower(b.email)=lower(address) and b.reason='invalid') then 'invalid' end
$function$;
notify pgrst,'reload schema';
commit;
