set request.jwt.claim.sub='00000000-0000-4000-8000-000000000001';
set role authenticated;
do $$
declare v uuid;
begin
 select revision into strict v from scheduler.proposal_templates;
 update scheduler.proposal_templates set enabled=false where revision=v;
 if exists(select from scheduler.proposal_templates where revision=v) then raise exception 'revision unchanged'; end if;
 insert into scheduler.proposal_templates(name,subject,body,enabled) values ('test','{기관명}','Hello',true);
end $$;
reset role;
set request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
set role authenticated;
do $$
begin
 if exists(select from scheduler.proposal_templates) then raise exception 'read admin templates'; end if;
 begin
  insert into scheduler.proposal_templates(name,subject,body) values ('bad','bad','bad');
  raise exception 'staff insert';
 exception when insufficient_privilege then null; end;
 if has_function_privilege('authenticated','scheduler.reserve_template_proposal(uuid,text,uuid,uuid,uuid,text,uuid,uuid,text,text)','execute')
 then raise exception 'unauthorized reservation'; end if;
end $$;
reset role;
do $$
declare
 org uuid:=(select organization_id from scheduler.proposal_recipients where email='sales@example.org');
 choices jsonb:=scheduler.proposal_mail_options('sales',org);
 rev uuid:=(choices#>>'{templates,0,revision}')::uuid;
 contact uuid:=(choices#>>'{recipients,0,revision}')::uuid;
 file uuid:=gen_random_uuid();
 request uuid:=gen_random_uuid();
begin
 if jsonb_array_length(choices->'templates')<>1 or choices#>>'{templates,0,name}' is distinct from 'test'
 or choices->>'organization' is null then raise exception 'wrong template options'; end if;
 insert into scheduler.proposal_library(id,title,guidance,enabled) values(file,'test','',true);
 perform scheduler.reserve_template_proposal(auth.uid(),'sales',org,contact,file,'test',request,rev,'subject','body');
 if not exists(select from scheduler.proposal_dispatches where id=request and mail_body='body' and mail_subject='subject' and template_revision=rev)
 then raise exception 'snapshot missing'; end if;
 update scheduler.proposal_templates set body='changed' where revision=rev;
 begin
  perform scheduler.reserve_template_proposal(auth.uid(),'sales',org,contact,file,'test',gen_random_uuid(),rev,'old','body');
  raise exception 'stale template accepted';
 exception when invalid_parameter_value then null; end;
end $$;
