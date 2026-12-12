set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
do $$
declare
 s uuid:=(select id from scheduler.schools limit 1);
 c uuid:=(select id from scheduler.sales_contacts limit 1);
 token uuid;
begin
 update scheduler.schools set contact_email='school@example.org' where id=s;
 update scheduler.sales_contacts set email='person@example.org' where id=c;
 select revision into strict token from scheduler.list_proposal_recipients() where email='school@example.org';
 perform scheduler.review_proposal_recipient(token,'approved');
 if not exists(select from scheduler.list_proposal_recipients() where email='school@example.org' and state='approved')
 then raise exception 'approval failed'; end if;
 begin
  perform scheduler.review_proposal_recipient(token,'rejected');
  raise exception 'stale approval accepted';
 exception when no_data_found then null; end;
 update scheduler.schools set contact_email=null where id=s;
 update scheduler.schools set contact_email='school@example.org' where id=s;
 if not exists(select from scheduler.list_proposal_recipients() where email='school@example.org' and state='pending')
 then raise exception 'old approval restored'; end if;
 select revision into strict token from scheduler.list_proposal_recipients() where email='person@example.org';
 perform scheduler.review_proposal_recipient(token,'rejected');
 update scheduler.sales_contacts set email='invalid' where id=c;
 select revision into strict token from scheduler.list_proposal_recipients() where email='invalid' and state='pending';
 begin
  perform scheduler.review_proposal_recipient(token,'approved');
  raise exception 'invalid address approved';
 exception when invalid_parameter_value then null; end;
 update auth.users set email='teacher@example.org' where id=auth.uid();
 if scheduler.recipient_block('TEACHER@example.org') is distinct from 'internal' then raise exception 'account allowed'; end if;
end $$;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
set role authenticated;
do $$
begin
 begin
  perform scheduler.list_proposal_recipients();
  raise exception 'instructor read list';
 exception when insufficient_privilege then null; end;
 begin
  perform scheduler.review_proposal_recipient(gen_random_uuid(),'approved');
  raise exception 'instructor reviewed';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
