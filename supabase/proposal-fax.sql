begin;
set local lock_timeout='5s';
create table if not exists scheduler.fax_numbers (
 kind text not null check(kind in ('school','sales')), org uuid not null,
 number text not null check(number ~ '^0[2-9][0-9]{7,10}$'),
 primary key(kind,org)
);
create table if not exists scheduler.fax_jobs (
 id uuid primary key default gen_random_uuid(), actor uuid not null default auth.uid(),
 kind text not null, org uuid not null, number text not null, organization text not null,
 files jsonb not null, cover boolean not null, recipient text not null,
 created_at timestamptz not null default now(), result text check(result in ('sent','failed')),
 recorded_at timestamptz
);
create index if not exists fax_jobs_org on scheduler.fax_jobs(kind,org,recorded_at desc);
alter table scheduler.fax_numbers enable row level security;
alter table scheduler.fax_jobs enable row level security;
revoke all on scheduler.fax_numbers,scheduler.fax_jobs from public,anon,authenticated;

create or replace function scheduler.fax_workspace(p_kind text,p_org uuid,p_job uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j scheduler.fax_jobs; org_name text; current_number text;
begin
 if not scheduler.active_transfer_staff() then raise insufficient_privilege; end if;
 if p_job is not null then
   select * into strict j from scheduler.fax_jobs where id=p_job and actor=auth.uid()
     and created_at>now()-interval '30 minutes' and result is null;
   p_kind:=j.kind; p_org:=j.org;
 end if;
 if not scheduler.proposal_scope(auth.uid(),p_kind,p_org) then raise insufficient_privilege; end if;
 select number into current_number from scheduler.fax_numbers where kind=p_kind and org=p_org;
 org_name:=case when p_kind='school' then (select name from scheduler.schools where id=p_org)
   else (select name from scheduler.sales_organizations where id=p_org) end;
 if p_job is not null and (j.number is distinct from current_number or j.organization is distinct from org_name or
   exists(select from jsonb_array_elements(j.files) x where not exists(
     select from scheduler.proposal_library f where f.enabled and f.id::text=x->>'id' and f.title=x->>'title')))
 then raise invalid_parameter_value; end if;
 return jsonb_build_object('kind',p_kind,'org',p_org,'organization',org_name,'number',current_number,
   'job',case when p_job is not null then to_jsonb(j) end,
   'files',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title) order by created_at desc)
     from scheduler.proposal_library where enabled),'[]'::jsonb),
   'history',coalesce((select jsonb_agg(h order by h.recorded_at desc) from
     (select number,files,result,recorded_at,cover,recipient from scheduler.fax_jobs
      where kind=p_kind and org=p_org and result is not null order by recorded_at desc limit 30) h),'[]'::jsonb));
end $$;

create or replace function scheduler.save_fax_number(p_kind text,p_org uuid,p_number text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not scheduler.active_transfer_staff() or not scheduler.proposal_scope(auth.uid(),p_kind,p_org)
 then raise insufficient_privilege; end if;
 if p_number='' then
   delete from scheduler.fax_numbers where kind=p_kind and org=p_org;
 else
   insert into scheduler.fax_numbers values(p_kind,p_org,p_number)
    on conflict(kind,org) do update set number=excluded.number;
 end if;
end $$;

create or replace function scheduler.prepare_fax(p_kind text,p_org uuid,p_number text,p_files uuid[],p_cover boolean,p_recipient text)
returns uuid language plpgsql security definer set search_path='' as $$
declare info jsonb; selected jsonb; job_id uuid;
begin
 info:=scheduler.fax_workspace(p_kind,p_org);
 if p_number is null or p_number is distinct from info->>'number' or length(p_recipient)>60
    or cardinality(p_files) not between 1 and 4 or cardinality(p_files) is null
    or cardinality(p_files)<>(select count(distinct x) from unnest(p_files) x)
 then raise invalid_parameter_value; end if;
 select jsonb_agg(f order by array_position(p_files,(f->>'id')::uuid)) into selected
   from jsonb_array_elements(info->'files') f where (f->>'id')::uuid=any(p_files);
 if jsonb_array_length(selected) is distinct from cardinality(p_files) then raise invalid_parameter_value; end if;
 delete from scheduler.fax_jobs where actor=auth.uid() and result is null and created_at<now()-interval '30 minutes';
 insert into scheduler.fax_jobs(kind,org,number,organization,files,cover,recipient)
 values(p_kind,p_org,p_number,info->>'organization',selected,p_cover,btrim(p_recipient)) returning id into job_id;
 return job_id;
end $$;

create or replace function scheduler.record_fax(p_job uuid,p_result text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not scheduler.active_transfer_staff() or p_result is null or p_result not in ('sent','failed')
 then raise insufficient_privilege; end if;
 update scheduler.fax_jobs set result=p_result,recorded_at=now()
 where id=p_job and actor=auth.uid() and result is null and created_at>now()-interval '30 minutes'
   and scheduler.proposal_scope(auth.uid(),kind,org);
 if not found then raise invalid_parameter_value; end if;
end $$;
revoke all on function scheduler.fax_workspace(text,uuid,uuid),scheduler.save_fax_number(text,uuid,text),
 scheduler.prepare_fax(text,uuid,text,uuid[],boolean,text),scheduler.record_fax(uuid,text) from public,anon;
grant execute on function scheduler.fax_workspace(text,uuid,uuid),scheduler.save_fax_number(text,uuid,text),
 scheduler.prepare_fax(text,uuid,text,uuid[],boolean,text),scheduler.record_fax(uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
