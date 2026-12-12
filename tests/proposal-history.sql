set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare
 actor uuid:='00000000-0000-4000-8000-000000000003';
 f uuid:=gen_random_uuid();
 org uuid; rev uuid; req uuid; k text; a uuid; outcome text;
begin
 insert into scheduler.proposal_library(id,title,guidance,enabled) values(f,'history','',true);
 foreach k in array array['school','sales'] loop
   select organization_id,revision into strict org,rev from scheduler.proposal_recipients
   where email=case k when 'sales' then 'sales@example.org' else 'new@example.org' end;
   if k='school' then
     perform scheduler.review_proposal_recipient(rev,'approved');
     select revision into strict rev from scheduler.proposal_recipients where source_id=org;
   end if;
   foreach outcome in array array['failed','accepted'] loop
     req:=gen_random_uuid();
     perform scheduler.reserve_proposal(actor,k,org,rev,f,'history',req);
     update scheduler.proposal_dispatches set mail_body='private',status=outcome where id=req;
     update scheduler.proposal_dispatches set status=outcome where id=req;
     select activity_id into strict a from scheduler.proposal_dispatches where id=req;
     if (a is null)<>(outcome='failed') then raise exception 'activity mismatch % %',k,outcome; end if;
   end loop;
   perform scheduler.retry_dispatch_activity(req);
   if not exists(select from scheduler.proposal_history() where id=req and logged and mail_body='private' and organization_name is not null)
     then raise exception 'missing snapshot'; end if;
   perform set_config('request.jwt.claim.sub',actor::text,true);
   if not exists(select from scheduler.proposal_history(k,org) where id=req and mail_body is null) then raise exception 'scope'; end if;
   begin
     perform scheduler.proposal_history();
     raise exception 'unrestricted history';
   exception when insufficient_privilege then null; end;
   perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
 end loop;
 if (select count(*) from scheduler.school_contact_history where new_note like '%history%' and recorded_by=actor and proposal_status='submitted')<>1
 or (select count(*) from scheduler.sales_activities where summary like '%history%' and created_by=actor and proposal_status='submitted')<>1
 or not exists(select from scheduler.schools where contact_email='new@example.org' and proposal_status='submitted')
 then raise exception 'wrong timeline'; end if;
end $$;
-- An SMTP acceptance survives a temporary timeline failure. Recovery must not resend.
create function scheduler.fixture_stop_activity() returns trigger language plpgsql as $$
begin raise exception 'temporary failure'; end $$;
create trigger fixture_stop before insert on scheduler.sales_activities
for each row execute function scheduler.fixture_stop_activity();
do $$
declare req uuid:=gen_random_uuid();
begin
 insert into scheduler.proposal_dispatches(id,kind,actor,organization_id,revision,email,title,proposal_id)
 select req,kind,actor,organization_id,revision,email,'retry test',proposal_id from scheduler.proposal_dispatches
 where kind='sales' and status='accepted' limit 1;
 update scheduler.proposal_dispatches set status='accepted' where id=req;
 if not exists(select from scheduler.proposal_dispatches where id=req and status='accepted' and activity_id is null)
 then raise exception 'lost acceptance'; end if;
 drop trigger fixture_stop on scheduler.sales_activities;
 perform scheduler.retry_dispatch_activity(req);
 perform scheduler.retry_dispatch_activity(req);
 if (select count(*) from scheduler.sales_activities where summary like '%retry test%')<>1
 then raise exception 'recovery failed'; end if;
end $$;
