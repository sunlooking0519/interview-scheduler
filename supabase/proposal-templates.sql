begin;
set local lock_timeout='5s';
create table if not exists scheduler.proposal_templates (
 id uuid primary key default gen_random_uuid(),
 revision uuid not null unique default gen_random_uuid(),
 name text not null check (length(btrim(name)) between 1 and 80),
 subject text not null check (length(btrim(subject)) between 1 and 180 and subject !~ '[[:cntrl:]]'),
 body text not null check (length(btrim(body)) between 1 and 8000),
 enabled boolean not null default false,
 updated_at timestamptz not null default now(),
 updated_by uuid default auth.uid()
);
alter table scheduler.proposal_templates add column if not exists card text
 check (card is null or (octet_length(card)<=400000 and card ~ '^/9j/[A-Za-z0-9+/]+={0,2}$'));
alter table scheduler.proposal_templates add column if not exists card2 text
 check (card2 is null or (octet_length(card2)<=400000 and card2 ~ '^/9j/[A-Za-z0-9+/]+={0,2}$')),
 add column if not exists prefer_second boolean not null default false;
alter table scheduler.proposal_templates enable row level security;
revoke all on scheduler.proposal_templates from public,anon,authenticated;
grant select,insert(name,subject,body,enabled,card,card2,prefer_second),update(name,subject,body,enabled,card,card2,prefer_second) on scheduler.proposal_templates to authenticated;
drop policy if exists template_admin on scheduler.proposal_templates;
create policy template_admin on scheduler.proposal_templates for all to authenticated
using(scheduler.can_read_work_transfers()) with check(scheduler.can_read_work_transfers());

create or replace function scheduler.template_revision() returns trigger
language plpgsql set search_path='' as $$
begin
 new.revision:=gen_random_uuid();
 new.updated_at:=now();
 new.updated_by:=auth.uid();
 return new;
end $$;
drop trigger if exists template_change on scheduler.proposal_templates;
create trigger template_change before update on scheduler.proposal_templates
for each row execute function scheduler.template_revision();

insert into scheduler.proposal_templates(id,name,subject,body,enabled)
values('55220d87-faa2-4516-b14c-102386fcf371','교육 프로그램 제안','[{회사명}] {기관명} 교육 프로그램 안내 · {제안서명}',
'안녕하세요. {담당자명}님.
{회사명} 김경희입니다.

{제안서명} 제안서를 첨부해 드려요.

교육 일정과 비용은 추후 협의 가능하니 프로그램이나 일정에 관해 궁금한 점이 있으시면 편하게 연락 주세요.

감사합니다.
{회사명} 김경희 드림',true)
on conflict(id) do nothing;

create or replace function scheduler.proposal_mail_options(p_kind text,p_org uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare choices jsonb;
begin
 choices:=scheduler.proposal_options(p_kind,p_org);
 return choices || jsonb_build_object('organization',
   case when p_kind='school' then (select name from scheduler.schools where id=p_org)
   else (select name from scheduler.sales_organizations where id=p_org) end,
   'templates',coalesce((select jsonb_agg(jsonb_build_object('revision',revision,'name',name,
   'subject',subject,'body',body,'card',card,'card2',card2,'prefer_second',prefer_second) order by name,id) from scheduler.proposal_templates where enabled),'[]'::jsonb));
end $$;
revoke all on function scheduler.proposal_mail_options(text,uuid) from public,anon;
grant execute on function scheduler.proposal_mail_options(text,uuid) to authenticated;

alter table scheduler.proposal_dispatches
 add column if not exists template_revision uuid,
 add column if not exists mail_subject text,
 add column if not exists mail_body text;

create or replace function scheduler.reserve_template_proposal(p_actor uuid,p_kind text,p_org uuid,
 p_revision uuid,p_file uuid,p_title text,p_request uuid,p_template uuid,p_subject text,p_body text)
returns text language plpgsql security definer set search_path='' as $$
declare address text;
begin
 perform 1 from scheduler.proposal_templates where revision=p_template and enabled for share;
 if not found then raise invalid_parameter_value; end if;
 address:=scheduler.reserve_proposal(p_actor,p_kind,p_org,p_revision,p_file,p_title,p_request);
 if address is not null then
   update scheduler.proposal_dispatches set template_revision=p_template,mail_subject=p_subject,mail_body=p_body where id=p_request;
 end if;
 return address;
end $$;
revoke all on function scheduler.reserve_template_proposal(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function scheduler.reserve_template_proposal(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
