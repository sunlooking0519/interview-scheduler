begin;
set local lock_timeout='5s';
create table if not exists scheduler.proposal_followups (
 id bigint generated always as identity primary key,
 dispatch_id uuid not null references scheduler.proposal_dispatches(id) on delete cascade,
 replied boolean not null,
 due date,
 note text not null check(length(note)<=500),
 editor uuid not null,
 recorded_at timestamptz not null default clock_timestamp()
);
create index if not exists followup_latest on scheduler.proposal_followups(dispatch_id,id desc);
alter table scheduler.proposal_followups enable row level security;
revoke all on scheduler.proposal_followups from public,anon,authenticated;

create or replace function scheduler.proposal_followup_list()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not scheduler.active_transfer_staff() then raise insufficient_privilege; end if;
 return coalesce((select jsonb_agg(jsonb_build_object(
 'id',d.id,'kind',d.kind,'org',d.organization_id,'name',d.organization_name,
 'contact',d.contact_name,'email',d.email,'title',d.title,'sent',d.started_at,
 'version',coalesce(last_entry.id,0)::text,'replied',coalesce(last_entry.replied,false),
 'due',case when last_entry.id is null then (d.started_at at time zone 'Asia/Seoul')::date+3 else last_entry.due end,
 'records',coalesce((select jsonb_agg(jsonb_build_object('note',f.note,'at',f.recorded_at,
 'editor',coalesce(nullif(u.raw_user_meta_data->>'full_name',''),'이름 미등록'),
 'due',f.due,'replied',f.replied) order by f.id desc)
 from scheduler.proposal_followups f left join auth.users u on u.id=f.editor where f.dispatch_id=d.id),'[]'::jsonb))
 order by d.started_at desc)
 from scheduler.proposal_dispatches d left join lateral (
 select * from scheduler.proposal_followups where dispatch_id=d.id order by id desc limit 1
 ) last_entry on true
 where d.status='accepted' and scheduler.proposal_scope(auth.uid(),d.kind,d.organization_id)),'[]'::jsonb);
end $$;

create or replace function scheduler.save_proposal_followup(p_id uuid,p_version bigint,p_replied boolean,p_due date,p_note text)
returns void language plpgsql security definer set search_path='' as $$
declare d scheduler.proposal_dispatches%rowtype; prev scheduler.proposal_followups%rowtype;
begin
 if not scheduler.active_transfer_staff() then raise insufficient_privilege; end if;
 select * into strict d from scheduler.proposal_dispatches where id=p_id and status='accepted' for update;
 if not scheduler.proposal_scope(auth.uid(),d.kind,d.organization_id) then raise insufficient_privilege; end if;
 select * into prev from scheduler.proposal_followups where dispatch_id=p_id order by id desc limit 1;
 if p_version is distinct from coalesce(prev.id,0) then raise serialization_failure; end if;
 if p_replied is distinct from coalesce(prev.replied,false) and not scheduler.can_read_work_transfers()
 then raise insufficient_privilege; end if;
 insert into scheduler.proposal_followups(dispatch_id,replied,due,note,editor)
 values(p_id,p_replied,p_due,btrim(p_note),auth.uid());
end $$;
revoke all on function scheduler.proposal_followup_list(),scheduler.save_proposal_followup(uuid,bigint,boolean,date,text) from public,anon;
grant execute on function scheduler.proposal_followup_list(),scheduler.save_proposal_followup(uuid,bigint,boolean,date,text) to authenticated;
notify pgrst,'reload schema';
commit;
