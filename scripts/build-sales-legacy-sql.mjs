import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import ExcelJS from "exceljs";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: node scripts/build-sales-legacy-sql.mjs INPUT.xlsx OUTPUT.sql");
const bytes = await readFile(input);
const digest = createHash("sha256").update(bytes).digest("hex");
const workbook = new ExcelJS.Workbook();
await workbook.xlsx.load(bytes);
const sheet = workbook.getWorksheet("김경희");
if (!sheet) throw new Error("김경희 시트가 없습니다.");

function cellText(cell) {
  const value = cell.value;
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" || typeof value === "number") return String(value).replace(/\r\n/g, "\n");
  if (typeof value.text === "string" && typeof value.hyperlink === "string") return value.text;
  throw new Error(`${cell.address}: 수식 또는 읽을 수 없는 값`);
}
function day(value, address, allowSuffix = false) {
  if (!value.trim()) return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})(?:\n([\s\S]+))?$/);
  if (!match || match[2] && !allowSuffix || new Date(`${match[1]}T00:00:00Z`).toISOString().slice(0, 10) !== match[1])
    throw new Error(`${address}: 날짜 형식 확인 필요: ${value}`);
  return { date: match[1], annotation: match[2]?.trim() ?? "" };
}
const statuses = new Map([["제출 완료", "submitted"], ["제출완료", "submitted"],
  ["기본제안서제출완료", "submitted"], ["제출 예정", "planned"], ["미제출", "not_submitted"]]);
const rows = [];
for (let n = 2; n <= sheet.rowCount; n++) {
  const row = sheet.getRow(n);
  if (!row.hasValues) continue;
  const raw = Object.fromEntries(["name", "region", "visitDate", "updatedDate", "proposalStatus",
    "contactNames", "phone", "mobile", "email", "note"].map((key, index) => [key, cellText(row.getCell(index + 1))]));
  const name = raw.name.trim();
  if (!name) throw new Error(`${n}행: 기관명 없음`);
  const visit = day(raw.visitDate, `C${n}`);
  const update = day(raw.updatedDate, `D${n}`, true);
  const status = raw.proposalStatus.trim() ? statuses.get(raw.proposalStatus.trim()) : null;
  if (raw.proposalStatus.trim() && !status) throw new Error(`${n}행: 제안서 제출 상태 확인 필요`);
  const split = (value) => value.split("\n").map((part) => part.trim());
  const names = split(raw.contactNames);
  const phones = split(raw.phone);
  const mobiles = split(raw.mobile);
  const emails = split(raw.email).map((part) => part.match(/[^\s@()]+@[^\s@()]+\.[^\s@()]+/)?.[0] ?? "");
  const count = Math.max(names.length, phones.length, mobiles.length, emails.length);
  const contacts = [];
  for (let i = 0; i < count; i++) {
    const contact = { name: names[i] || "담당자 미상", phone: phones[i] || "", mobile: mobiles[i] || "", email: emails[i] || "" };
    if (!contact.phone && !contact.mobile && !contact.email && contact.name === "담당자 미상") continue;
    if (!contacts.some((item) => JSON.stringify(item) === JSON.stringify(contact))) contacts.push(contact);
  }
  let note = raw.note.trim();
  if (update?.annotation && !note.includes(update.annotation)) note = [note, `[최근 업데이트 셀 메모] ${update.annotation}`].filter(Boolean).join("\n");
  rows.push({ row_no: n, name, region: raw.region.trim(), visit_date: visit?.date ?? null,
    update_date: update?.date ?? null, proposal_status: status ?? null, note, contacts, raw });
}
if (rows.length !== 178 || new Set(rows.map((row) => row.row_no)).size !== 178)
  throw new Error("김경희 시트의 178행을 모두 읽지 못했습니다.");
const tag = "$sales_source$";
const json = JSON.stringify(rows);
if (json.includes(tag)) throw new Error("SQL 구분자가 데이터에 들어 있습니다.");
const sql = `-- 김경희 시트 178행 전용. 운영 Supabase 프로젝트 sgrzjbvmxtimeirkiscy SQL Editor에서 전체 선택 후 실행.
-- 원본 SHA-256 ${digest}
-- 기존 기관/상담/담당자는 삭제하지 않습니다. 동일 파일 재실행은 원본 행 기록을 기준으로 건너뜁니다.
begin;

create table if not exists scheduler.sales_legacy_excel_rows (
  file_digest text not null,
  row_no integer not null,
  organization_id uuid not null references scheduler.sales_organizations(id) on delete cascade,
  source_data jsonb not null,
  imported_at timestamptz not null default now(),
  primary key (file_digest, row_no)
);
alter table scheduler.sales_legacy_excel_rows enable row level security;
revoke all on scheduler.sales_legacy_excel_rows from anon, authenticated;

create temporary table sales_source on commit drop as
select * from jsonb_to_recordset(${tag}${json}${tag}::jsonb)
  as x(row_no integer, name text, region text, visit_date date, update_date date,
       proposal_status text, note text, contacts jsonb, raw jsonb);

do $sales_import$
declare
  v_owner uuid;
  v_workspace uuid;
  v_row record;
  v_contact jsonb;
  v_org uuid;
  v_exact_count integer;
  v_email_count integer;
  v_person uuid;
  v_current_status text;
  v_note_needed boolean;
  v_status_needed boolean;
  v_summary text;
  v_inserted integer := 0;
  v_new_organizations integer := 0;
  v_new_contacts integer := 0;
  v_new_activities integer := 0;
begin
  if (select count(*) from sales_source) <> 178 then raise exception '원본 행 수가 178이 아닙니다'; end if;
  if exists (select 1 from sales_source group by row_no having count(*) > 1) then
    raise exception '원본 행 번호가 중복되었습니다'; end if;
  select id into v_owner from auth.users where lower(email) = 'sunlooking0519@gmail.com';
  if v_owner is null then raise exception '최고관리자 계정을 찾지 못했습니다'; end if;
  insert into scheduler.sales_workspaces(owner_user_id) values (v_owner)
    on conflict (owner_user_id) do update set owner_user_id = excluded.owner_user_id
    returning id into v_workspace;

  for v_row in select * from sales_source order by row_no loop
    if exists (select 1 from scheduler.sales_legacy_excel_rows
        where file_digest = '${digest}' and row_no = v_row.row_no) then continue; end if;

    select count(*), min(id::text)::uuid into v_exact_count, v_org
    from scheduler.sales_organizations
    where created_by = v_owner and workspace_id = v_workspace
      and lower(regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g')) =
          lower(regexp_replace(btrim(v_row.name), '[[:space:]]+', ' ', 'g'));
    if v_exact_count > 1 then raise exception '%행: 동일 기관명 여러 건', v_row.row_no; end if;

    -- 이름이 달라진 기관은 정확히 같은 담당자 이메일이 한 기관에서만 확인될 때 연결합니다.
    if v_org is null then
      select count(distinct o.id), min(o.id::text)::uuid into v_email_count, v_org
      from scheduler.sales_organizations o
      join scheduler.sales_contacts c on c.organization_id = o.id
      where o.created_by = v_owner and o.workspace_id = v_workspace
        and c.email is not null and lower(btrim(c.email)) in
          (select lower(btrim(x.value->>'email')) from jsonb_array_elements(v_row.contacts) x
            where nullif(btrim(x.value->>'email'), '') is not null);
      if v_email_count > 1 then raise exception '%행: 담당자 이메일이 여러 기관과 일치합니다', v_row.row_no; end if;
    end if;
    -- 운영 DB에서 확인한 오탈자 기관 2곳은 기존 ID로만 연결합니다.
    if v_row.row_no = 83 and v_org is distinct from '218fa326-d2c8-414b-81f1-2cbe87d946ab'::uuid then
      raise exception '83행 우석대학교 기존 기관과 일치하지 않습니다';
    end if;
    if v_row.row_no = 88 and v_org is distinct from 'b101fc17-e848-41d9-87e5-a1438e9f15e0'::uuid then
      raise exception '88행 군산대학교 기존 기관과 일치하지 않습니다';
    end if;
    if v_org is null then
      insert into scheduler.sales_organizations(name, kind, stage, region, source, created_by, workspace_id)
      values (v_row.name, case when v_row.name ~ '학교|대학교' then 'school' else 'institution' end,
        'lead', nullif(v_row.region, ''), '11월영업권정리.xlsx', v_owner, v_workspace)
      returning id into v_org;
      v_new_organizations := v_new_organizations + 1;
    elsif nullif(v_row.region, '') is not null then
      update scheduler.sales_organizations set region = v_row.region
      where id = v_org and nullif(region, '') is null;
    end if;

    for v_contact in select value from jsonb_array_elements(v_row.contacts) loop
      select id into v_person from scheduler.sales_contacts
      where organization_id = v_org and (
        (nullif(v_contact->>'email','') is not null and lower(btrim(email)) = lower(btrim(v_contact->>'email')))
        or (nullif(v_contact->>'email','') is null and name = v_contact->>'name'
          and coalesce(phone,'') = coalesce(v_contact->>'phone','')
          and coalesce(mobile,'') = coalesce(v_contact->>'mobile','')))
      order by created_at, id limit 1;
      if v_person is null then
        insert into scheduler.sales_contacts(organization_id, name, phone, mobile, email)
        values (v_org, left(v_contact->>'name',120), nullif(v_contact->>'phone',''),
          nullif(v_contact->>'mobile',''), nullif(v_contact->>'email',''));
        v_new_contacts := v_new_contacts + 1;
      else
        update scheduler.sales_contacts set
          phone = coalesce(nullif(phone,''), nullif(v_contact->>'phone','')),
          mobile = coalesce(nullif(mobile,''), nullif(v_contact->>'mobile','')),
          email = coalesce(nullif(email,''), nullif(v_contact->>'email',''))
        where id = v_person;
      end if;
      v_person := null;
    end loop;

    select proposal_status into v_current_status from scheduler.sales_activities
      where organization_id = v_org and proposal_status is not null
      order by coalesce(management_updated_on, (created_at at time zone 'Asia/Seoul')::date) desc,
        created_at desc, id desc limit 1;
    v_note_needed := nullif(v_row.note,'') is not null and not exists (
      select 1 from scheduler.sales_activities
      where organization_id = v_org and position(v_row.note in summary) > 0);
    v_status_needed := v_row.proposal_status is not null
      and v_row.proposal_status is distinct from v_current_status;
    if v_note_needed or v_status_needed then
      v_summary := case when v_note_needed then v_row.note
        else '상태 변경 · 11월영업권정리.xlsx 제안서 상태 반영' end;
      insert into scheduler.sales_activities(
        organization_id, activity_type, reaction, summary, occurred_at, created_by,
        visit_region, proposal_status, management_updated_on)
      values (v_org, case when v_row.visit_date is not null and not exists
          (select 1 from scheduler.sales_activities where organization_id = v_org) then 'visit' else 'note' end,
        null, v_summary,
        (coalesce(v_row.update_date, v_row.visit_date)::timestamp + interval '12 hours') at time zone 'Asia/Seoul',
        v_owner, nullif(v_row.region,''), v_row.proposal_status,
        coalesce(v_row.update_date, v_row.visit_date));
      v_new_activities := v_new_activities + 1;
    end if;
    if v_row.visit_date is not null then
      update scheduler.sales_organizations set last_contact_at = greatest(
        coalesce(last_contact_at, '-infinity'::timestamptz),
        (v_row.visit_date::timestamp + interval '12 hours') at time zone 'Asia/Seoul')
      where id = v_org;
    end if;
    if v_row.proposal_status = 'submitted' then
      update scheduler.sales_organizations set stage = 'proposal'
      where id = v_org and stage in ('lead','contacted','meeting');
    end if;
    insert into scheduler.sales_legacy_excel_rows(file_digest,row_no,organization_id,source_data)
      values ('${digest}', v_row.row_no, v_org, v_row.raw);
    v_inserted := v_inserted + 1;
  end loop;
  raise notice 'imported rows=%, new organizations=%, new contacts=%, new activities=%',
    v_inserted, v_new_organizations, v_new_contacts, v_new_activities;
end;
$sales_import$;

select count(*) as archived_source_rows,
  count(distinct organization_id) as linked_organizations,
  count(*) filter (where source_data->>'name' is null) as invalid_rows
from scheduler.sales_legacy_excel_rows where file_digest = '${digest}';
commit;
`;
await writeFile(output, sql, "utf8");
console.log(JSON.stringify({ rows: rows.length, contacts: rows.reduce((n, row) => n + row.contacts.length, 0),
  digest, output, bytes: Buffer.byteLength(sql) }));
