import { InterviewTransfer } from "./interview-transfer";
import { WorkTransfer } from "./work-transfer";
import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";
import { createServiceClient } from "../../../../lib/supabase/service";
import { buildInstructorHierarchy, type HiredTeacher, type StaffAccount } from "@/features/admin/instructor-hierarchy";
import { loadSalesOrganizationData } from "@/server/sales-organization-data";
import { SalesExportDialog } from "@/features/admin/components/sales-export-dialog";
import { SchoolExportDialog } from "@/features/admin/components/school-export-dialog";
import { ManagerSchoolActivity, type ManagerSchoolActivityRow } from "@/features/admin/components/manager-school-activity";
import { groupSchoolActivitiesByRecorder } from "@/features/admin/school-activity-model";
import { setInstructorAccess } from "./actions";

export const dynamic = "force-dynamic";

const dateLabel = (value: string) => new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "short", day: "numeric" }).format(new Date(value));
const proposalLabels: Record<string, string> = { not_submitted: "미제출", planned: "제출 예정", submitted: "제출 완료" };
const reactionLabels: Record<string, string> = { interested: "관심 높음", reviewing: "검토 중", waiting: "시기 대기", neutral: "보통", no_budget: "예산 없음", not_interested: "관심 없음", no_response: "응답 없음" };
const salesStages: Record<string, string> = { lead: "신규", contacted: "접촉", meeting: "상담", proposal: "제안", won: "성사", lost: "종료" };
type ManagedSchool = { id: string; assigned_to: string | null; name: string; province: string; district: string; level: string; contact_date: string | null; proposal_status: string | null };
type SchoolHistoryRecord = { id: string; school_id: string; recorded_by: string; contact_date: string; created_at: string; contact_method: string; proposal_status: string | null; reaction: string | null; new_note: string | null; change_summary: string };
type ManagerInterview = { id: number | string; owner_id: string; name: string; phone: string; interview_date: string; interview_time: string; status: string; hired_at: string | null };
const messages: Record<string, string> = {
  transferError: "이관 결과를 확인할 수 없습니다. 이관 내역과 현재 배정, 해당 이관 SQL 적용 여부를 확인하세요.",
  on_leave: "휴직 처리했습니다. 담당 업무와 기록은 유지됩니다.",
  resigned: "퇴사 처리했습니다. 퇴사 탭에서 남은 업무를 확인해 주세요.",
  restored: "복귀 처리했습니다. 기존 담당 업무에 다시 접근할 수 있습니다.",
  approved: "중간관리자 권한을 부여했습니다. 이제 면접과 채용을 처리할 수 있습니다.",
  revoked: "중간관리자 권한을 해제했습니다. 기존 채용 기록은 보존됩니다.",
  invalid: "현재 강사 상태와 확인 항목을 다시 확인해 주세요.", protected: "최고관리자 계정은 이 화면에서 변경할 수 없습니다.",
  unlinked: "채용 기록과 연결되지 않은 요청입니다. 이름·이메일·채용 상태를 확인해 주세요.",
  setup: "권한 승인 전에 Supabase에 instructor-hiring-migration.sql을 적용해 주세요.",
  error: "권한을 변경하지 못했습니다. 잠시 후 다시 시도해 주세요.",
};

const staffStates = { instructor: "활동중", on_leave: "휴직", resigned: "퇴사" } as const;

function StatusControls({ account }: { account: StaffAccount }) {
  const active = account.role === "instructor";
  return <details className="mt-4 rounded-xl border border-slate-200 bg-white p-3 text-sm">
    <summary className="cursor-pointer font-semibold text-indigo-800">강사 상태 변경</summary>
    <form action={setInstructorAccess} className="mt-3 space-y-3">
      <input type="hidden" name="id" value={account.id} />
      <input type="hidden" name="expectedRole" value={account.role} />
      <label className="block font-medium">변경할 상태
        <select name="action" required defaultValue="" className="mt-1 block w-full rounded-lg border border-slate-300 p-2">
          <option value="" disabled>선택하세요</option>
          {active && <option value="leave">휴직</option>}
          {account.role !== "resigned" && <option value="resign">퇴사</option>}
          {!active && <option value="restore">복귀 · 로그인 및 담당 업무 접근 허용</option>}
          {active && <option value="revoke">권한 해제 · 승인 대기로 변경</option>}
        </select>
      </label>
      <p className="text-xs leading-5 text-slate-600">휴직·퇴사 시 로그인을 차단합니다. 학교, 영업기관, 예정 면접은 자동 이관되지 않습니다. 복귀 시 기존 업무에 다시 접근할 수 있습니다.</p>
      <label className="flex items-start gap-2"><input type="checkbox" name="confirmed" value="yes" required className="mt-1" />
        {account.name || account.email} 강사의 담당 업무와 권한 변경을 확인했습니다.
      </label>
      <button className="rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white">상태 변경 확정</button>
    </form>
  </details>;
}

function TeacherList({ teachers }: { teachers: HiredTeacher[] }) {
  if (!teachers.length) return <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">아직 채용한 강사가 없습니다.</p>;
  return <ul className="divide-y divide-slate-100">{teachers.map((teacher) => <li key={teacher.id} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0"><div><p className="font-semibold text-slate-900">{teacher.name}</p><p className="text-xs text-slate-500">{teacher.phone}{teacher.email ? ` · ${teacher.email}` : ""}</p></div><span className="text-xs text-slate-500">채용 {dateLabel(teacher.hired_at)}</span></li>)}</ul>;
}

function ManagerInterviewList({ interviews }: { interviews: ManagerInterview[] }) {
  const now = new Date();
  const upcoming = interviews.filter(i => i.status === "confirmed" && !i.hired_at &&
    new Date(`${i.interview_date}T${i.interview_time}+09:00`) > now).length;
  return <div className="mt-4 border-t border-indigo-100 pt-3">
    <p className="text-sm font-bold text-slate-900">면접 현황 · 예정 {upcoming}건</p>
    <details className="mt-2">
      <summary className="cursor-pointer text-sm font-semibold text-indigo-700">면접 예약 {interviews.length}건 보기</summary>
      {interviews.length ? <ul className="mt-2 max-h-72 divide-y divide-indigo-100 overflow-y-auto">{interviews.map((interview) =>
        <li key={interview.id} className="py-2 text-sm text-slate-800">
          <strong>{interview.interview_date} {interview.interview_time} · {interview.name}</strong>
          <p className="mt-1 text-xs text-slate-600">{interview.hired_at ? "채용" : interview.status === "cancelled" ? "예약 취소" : "예약 확정"} · {interview.phone}</p>
        </li>
      )}</ul> : <p className="mt-2 text-sm text-slate-500">이 관리자의 면접 예약이 없습니다.</p>}
    </details>
  </div>;
}

function ManagerSchoolList({ managerId, managerName, schools, activities, exportDisabled }: { managerId: string; managerName: string; schools: ManagedSchool[]; activities: ManagerSchoolActivityRow[]; exportDisabled: boolean }) {
  const contacted = schools.filter((school) => school.contact_date).length;
  const submitted = schools.filter((school) => school.proposal_status === "submitted").length;
  return <div className="mt-4 border-t border-indigo-100 pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-bold text-slate-900">학교 관리 · 배정 {schools.length}곳</p><SchoolExportDialog manager={{ id: managerId, name: managerName }} count={schools.length} disabled={exportDisabled || !schools.length} /></div>
    <Link href={`/admin/schools?assignment=${managerId}#school-list`} className="mt-2 inline-block text-xs font-bold text-indigo-700 underline">학교 목록에서 보기</Link>
    <p className="mt-1 text-xs text-slate-600">접촉 학교 {contacted}곳 · 미접촉 {schools.length - contacted}곳 · 제안서 제출 완료 {submitted}곳 · 본인 활동 {activities.length}건</p>
    <ManagerSchoolActivity activities={activities} />
  </div>;
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<{ result?: string; state?: string }> }) {
  const { supabase } = await requireAdmin();
  const { result = "", state } = await searchParams;
  const selected = state === "resigned" || state === "on_leave" ? state : "instructor";
  let hiringError = "";
  let teachers: HiredTeacher[] = [];
  const accountTask = (async () => {
    const accounts: StaffAccount[] = [];
    try {
      const service = createServiceClient();
      for (let page = 1; page <= 10; page++) {
        const { data, error } = await service.auth.admin.listUsers({ page, perPage: 200 });
        if (error) throw error;
        for (const user of data.users) {
          const role = String(user.app_metadata.role ?? "");
          const requestedRole = String(user.user_metadata.requested_role ?? "");
          if (!["admin", "super_admin", "instructor", "on_leave", "resigned"].includes(role) && requestedRole !== "instructor") continue;
          accounts.push({
            handlesWork: user.app_metadata.handles_work === true,
            statusChangedAt: user.app_metadata.status_changed_at,
            statusChangedBy: user.app_metadata.status_changed_by,
            id: user.id, email: user.email ?? "", name: String(user.user_metadata.full_name ?? ""), role, requestedRole, createdAt: user.created_at, promotionCandidateId: String(user.app_metadata.promotion_candidate_id ?? "") });
        }
        if (data.users.length < 200) break;
      }
      return { accounts, error: "" };
    } catch {
      return { accounts: [], error: "계정 목록을 불러오지 못했습니다. Supabase 서버 키와 Auth 권한을 확인해 주세요." };
    }
  })();

  const hiresTask = supabase.schema("scheduler").from("interviews")
    .select("id,name,email,phone,interview_date,hired_at,hired_by")
    .not("hired_at", "is", null).order("hired_at", { ascending: false }).limit(1000);
  const managerInterviewsTask = (async () => {
    const rows: ManagerInterview[] = [];
    for (;;) {
      const { data, error, count } = await supabase.schema("scheduler").from("interviews")
        .select("id,owner_id,name,phone,interview_date,interview_time,status,hired_at", { count: "exact" })
        .not("owner_id", "is", null)
        .order("interview_date", { ascending: false }).order("interview_time", { ascending: false })
        .order("id").range(rows.length, rows.length + 999);
      if (error) return { data: [], error };
      rows.push(...(data ?? []));
      if (!data?.length || (count !== null && rows.length >= count)) return { data: rows, error: null };
    }
  })();
  const readinessTask = supabase.schema("scheduler").rpc("sales_transfer_ready");
  const salesTask = loadSalesOrganizationData(supabase);
  const schoolsTask = (async () => {
    const schools: ManagedSchool[] = [];
    for (let offset = 0; ; ) {
      const { data, error, count } = await supabase.schema("scheduler").from("schools")
        .select("id,assigned_to,name,province,district,level,contact_date,proposal_status", { count: "exact" })
        .order("id").range(offset, offset + 999);
      if (error) return { data: [] as ManagedSchool[], error };
      schools.push(...((data ?? []) as ManagedSchool[]));
      offset += data?.length ?? 0;
      if (!data?.length || (count !== null && offset >= count)) break;
    }
    return { data: schools.sort((a, b) => a.name.localeCompare(b.name, "ko")), error: null };
  })();
  const schoolHistoryTask = (async () => {
    const activities: SchoolHistoryRecord[] = [];
    for (let offset = 0; offset < 5000; offset += 1000) {
      const { data, error } = await supabase.schema("scheduler").from("school_contact_history")
        .select("id,school_id,recorded_by,contact_date,created_at,contact_method,proposal_status,reaction,new_note,change_summary")
        .order("created_at", { ascending: false }).order("id", { ascending: false }).range(offset, offset + 999);
      if (error) return { data: [] as SchoolHistoryRecord[], error };
      activities.push(...((data ?? []) as SchoolHistoryRecord[]));
      if ((data ?? []).length < 1000) break;
    }
    return { data: activities, error: null };
  })();
  const [{ accounts, error: accountError }, { data: hires, error: hiresError }, { data: managerInterviews, error: managerInterviewsError }, readiness, salesData, schoolsResult, schoolHistoryResult] = await Promise.all([
    accountTask, hiresTask, managerInterviewsTask, readinessTask, salesTask, schoolsTask, schoolHistoryTask,
  ]);
  if (hiresError) hiringError = "채용 기록을 불러오지 못했습니다. instructor-hiring-migration.sql 적용 여부를 확인해 주세요.";
  else teachers = (hires ?? []) as HiredTeacher[];

  const { topAdministrators, middleManagers, inactiveManagers, formerManagers, requests, teachersByRecruiter, directHires, unattributedHires } = buildInstructorHierarchy(accounts, teachers);
  middleManagers.sort((a, b) => (teachersByRecruiter.get(b.id)?.length ?? 0) - (teachersByRecruiter.get(a.id)?.length ?? 0) || a.name.localeCompare(b.name, "ko"));
  const activeManagers = [...middleManagers, ...topAdministrators.filter(a => a.handlesWork)];
  const recipients = activeManagers.map(m => ({ id: m.id, name: [m.name, m.email].filter(Boolean).join(" · ") }));
  const managers = selected === "instructor" ? activeManagers : inactiveManagers.filter(m => m.role === selected);
  const operators = new Map(topAdministrators.map(m => [m.id, m.name || m.email]));
  requests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const hiresById = new Map(teachers.map((teacher) => [String(teacher.id), teacher]));
  const interviewsByManager = new Map<string, ManagerInterview[]>();
  for (const interview of (managerInterviews ?? []) as ManagerInterview[]) {
    interviewsByManager.set(interview.owner_id, [...(interviewsByManager.get(interview.owner_id) ?? []), interview]);
  }
  const salesByManager = new Map<string, NonNullable<typeof salesData>["rows"]>();
  for (const organization of salesData?.rows ?? []) {
    const owner = organization.sales_workspaces?.owner_user_id;
    if (owner) salesByManager.set(owner, [...(salesByManager.get(owner) ?? []), organization]);
  }
  const salesError = salesData.loadError || salesData.rows.some(o => !o.sales_workspaces?.owner_user_id);
  const schoolsByManager = new Map<string, ManagedSchool[]>();
  for (const school of schoolsResult.data ?? []) if (school.assigned_to) schoolsByManager.set(school.assigned_to, [...(schoolsByManager.get(school.assigned_to) ?? []), school]);
  const schoolActivitiesByManager = groupSchoolActivitiesByRecorder(schoolsResult.data ?? [], schoolHistoryResult.data ?? []);
  return <div className="space-y-6">
    <header className="rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-indigo-800 p-6 text-white sm:p-8"><p className="text-xs font-bold tracking-[0.2em] text-indigo-200">INSTRUCTOR TEAM</p><h1 className="mt-3 text-3xl font-bold">강사 관리</h1><p className="mt-3 max-w-2xl text-sm leading-6 text-indigo-100">최고관리자가 면접·채용 권한을 가진 중간관리자를 승인하고, 각 관리자가 채용한 강사를 확인합니다.</p></header>
    {Object.hasOwn(messages, result) && <p role={["approved", "revoked", "restored", "on_leave", "resigned"].includes(result) ? "status" : "alert"} className="rounded-xl bg-indigo-50 p-4 text-sm text-indigo-800">{messages[result]}</p>}
    {accountError && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{accountError}</p>}
    {hiringError && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">{hiringError}</p>}
    {managerInterviewsError && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">중간관리자의 면접 예약을 불러오지 못했습니다.</p>}
    {!readiness.data && <p role="status" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">영업기관 이관을 사용할 수 없습니다. sales-work-transfer-migration.sql 적용 여부와 관리자 권한을 확인하세요.</p>}
    {salesError && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">강사별 영업 현황을 불러오지 못했습니다. sales-manager-workspaces-migration.sql 적용 여부를 확인해 주세요.</p>}
    {schoolsResult.error && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">강사별 학교 관리 현황을 불러오지 못했습니다. school-follow-up-migration.sql 적용 여부를 확인해 주세요.</p>}
    {schoolHistoryResult.error && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-800">강사별 학교 활동 기록을 불러오지 못했습니다.</p>}
    <section aria-label="강사 조직 요약" className="grid gap-3 sm:grid-cols-3"><div className="rounded-2xl border border-slate-200 bg-white p-5"><p className="text-sm font-semibold text-slate-600">최고관리자</p><p className="mt-2 text-3xl font-bold">{topAdministrators.length}</p></div><div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5"><p className="text-sm font-semibold text-indigo-700">중간관리자 · 면접·채용 권한</p><p className="mt-2 text-3xl font-bold">{middleManagers.length}</p></div><div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5"><p className="text-sm font-semibold text-emerald-700">채용강사</p><p className="mt-2 text-3xl font-bold">{teachers.length}</p></div></section>
  <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6"><h2 className="text-xl font-bold">강사 구조</h2><p className="mt-1 text-sm text-slate-500">채용자는 채용 버튼을 누른 계정의 기록입니다.</p><div className="mt-5 rounded-xl bg-slate-950 p-4 text-white"><p className="text-xs font-bold text-indigo-200">최고관리자</p><div className="mt-2 flex flex-wrap gap-2">{topAdministrators.map((account) => <span key={account.id} className="rounded-lg bg-white/10 px-3 py-2 text-sm">{account.name || account.email}</span>)}{!topAdministrators.length && <span className="text-sm text-slate-300">계정을 불러오지 못했습니다.</span>}</div></div><div className="mx-6 h-5 border-l-2 border-indigo-200"/>
    <nav aria-label="강사 상태" className="my-4 flex flex-wrap gap-2">
      {Object.entries(staffStates).map(([key, label]) => <Link key={key} href={`/admin/members?state=${key}`}
        aria-current={selected === key ? "page" : undefined}
        className={`rounded-full px-4 py-2 text-sm font-semibold ${selected === key ? "bg-indigo-700 text-white" : "bg-slate-100 text-slate-700"}`}>
        {label} {key === "instructor" ? activeManagers.length : accounts.filter(a => a.role === key).length}
      </Link>)}
      <Link className="rounded-full bg-slate-100 px-4 py-2 text-sm font-semibold" href="#requests">승인대기 {requests.length}</Link>
      <Link className="rounded-full bg-slate-100 px-4 py-2 text-sm font-semibold" href="/admin/members/performance">강사별 실적 →</Link>
      <Link className="rounded-full bg-slate-100 px-4 py-2 text-sm font-semibold" href="/admin/members/transfers">이관 내역 →</Link>
    </nav>
    <div className="grid gap-3 lg:grid-cols-2">{managers.map((manager) => { const recruited = teachersByRecruiter.get(manager.id) ?? []; const sales = salesByManager.get(manager.id) ?? []; return <article key={manager.id} className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-xs font-bold text-indigo-700">{manager.role === "admin" || manager.role === "super_admin" ? "최고관리자" : "중간관리자"} · {staffStates[selected]}</p><h3 className="mt-1 font-bold text-slate-950">{manager.name || manager.email}</h3><p className="text-xs text-slate-500">{manager.email}</p></div><span className="rounded-full bg-indigo-100 px-3 py-1 text-sm font-bold text-indigo-800">채용 {recruited.length}명</span></div>
      {manager.statusChangedAt && <p className="mt-2 text-xs text-slate-600">상태 변경 {dateLabel(manager.statusChangedAt)} · 처리자 {operators.get(manager.statusChangedBy ?? "") || "관리자"}</p>}
      {selected !== "instructor" && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">접근 차단 중 · 아래 배정 학교와 영업기관, 예정 면접의 인계 여부를 확인하세요.</p>}
      <Link className="mt-3 inline-block text-sm font-semibold text-indigo-700" href={`/admin/members/performance?member=${manager.id}`}>개인 실적 보기 →</Link>
      {!["admin", "super_admin"].includes(manager.role) && <StatusControls account={manager} />}
      <InterviewTransfer from={{ id: manager.id, name: manager.name || manager.email }} targets={recipients.filter(t => t.id !== manager.id)} />
      {readiness.data === true && !salesError && sales.length > 0 && <WorkTransfer kind="sales"
        key={"sales" + sales.map(o => o.id).join()}
        from={{ id: manager.id, name: manager.name || manager.email }}
        targets={recipients.filter(t => t.id !== manager.id)}
        rows={sales.map(o => ({ id: o.id, name: o.name, region: o.contactRegion || o.region || "지역 미등록", category: salesStages[o.stage ?? ""] ?? "단계 미기록" }))} />}
      {!schoolsResult.error && schoolsByManager.has(manager.id) && <WorkTransfer kind="school"
        key={"school" + (schoolsByManager.get(manager.id) ?? []).map(s => s.id).join()}
        from={{ id: manager.id, name: manager.name || manager.email }}
        targets={recipients.filter(t => t.id !== manager.id)}
        rows={(schoolsByManager.get(manager.id) ?? []).map(s => ({ id: s.id, name: s.name, region: s.province + " " + s.district, category: s.level }))} />}
      <div className="mt-4 border-t border-indigo-100 pt-3"><p className="mb-2 text-xs font-bold text-slate-600">이 관리자가 채용한 강사</p><TeacherList teachers={recruited}/></div><ManagerInterviewList interviews={interviewsByManager.get(manager.id) ?? []} /><div className="mt-4 border-t border-indigo-100 pt-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-bold text-slate-900">영업 현황 · 기관 {sales.length}곳</p><SalesExportDialog manager={{ id: manager.id, name: manager.name || manager.email }} count={sales.length} disabled={Boolean(salesError) || !sales.length} /></div><p className="mt-1 text-xs text-slate-600">제안서 제출 완료 {sales.filter((item) => item.proposalStatus === "submitted").length}곳 · 최근 업데이트 {sales[0] ? dateLabel(sales[0].lastUpdatedAt) : "없음"}</p><details className="mt-3"><summary className="cursor-pointer text-sm font-semibold text-indigo-700">기관별 상태 보기</summary><ul className="mt-2 max-h-72 divide-y divide-indigo-100 overflow-y-auto">{sales.map((item) => <li key={item.id} className="py-2 text-sm"><Link href={`/admin/sales/${item.id}`} className="font-semibold text-slate-900 underline">{item.name}</Link><p className="mt-1 text-xs text-slate-600">{salesStages[item.stage ?? ""] ?? "단계 미기록"} · {proposalLabels[item.proposalStatus ?? ""] ?? "제안서 미기록"} · {reactionLabels[item.reaction ?? ""] ?? "반응 미기록"} · {dateLabel(item.lastUpdatedAt)}</p></li>)}</ul>{!sales.length && <p className="mt-2 text-sm text-slate-500">등록된 기관이 없습니다.</p>}</details></div><ManagerSchoolList managerId={manager.id} managerName={manager.name || manager.email} schools={schoolsByManager.get(manager.id) ?? []} activities={schoolActivitiesByManager.get(manager.id) ?? []} exportDisabled={Boolean(schoolsResult.error || schoolHistoryResult.error)} /></article>; })}{!managers.length && <p className="rounded-xl bg-slate-50 p-5 text-sm text-slate-500">{staffStates[selected]} 상태의 강사가 없습니다.</p>}</div></section>
    {(directHires.length > 0 || formerManagers.length > 0 || unattributedHires.length > 0) && <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6"><h2 className="text-xl font-bold">다른 채용 기록</h2><div className="mt-4 space-y-4">{topAdministrators.filter((account) => teachersByRecruiter.has(account.id)).map((account) => <div key={account.id} className="rounded-xl border border-slate-200 p-4"><h3 className="mb-3 font-bold">최고관리자 직접 채용 · {account.name || account.email}</h3><TeacherList teachers={teachersByRecruiter.get(account.id) ?? []}/></div>)}{formerManagers.map((account) => <div key={account.id} className="rounded-xl border border-slate-200 p-4"><h3 className="mb-3 font-bold">권한 해제된 중간관리자 · {account.name || account.email}</h3><TeacherList teachers={teachersByRecruiter.get(account.id) ?? []}/></div>)}{unattributedHires.length > 0 && <div className="rounded-xl border border-amber-200 p-4"><h3 className="mb-3 font-bold">채용자 미확인</h3><TeacherList teachers={unattributedHires}/></div>}</div></section>}
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-2"><div><h2 id="requests" className="text-xl font-bold">관리자 승격 요청</h2><p className="mt-1 text-sm text-slate-500">채용 기록의 휴대전화로 신청자를 확인한 뒤 승인하세요. 확인을 누르면 면접·채용 권한이 부여됩니다.</p></div><Link href="/admin?list=hired" className="text-sm font-bold text-indigo-700">채용 목록 보기 →</Link></div>
      <div className="mt-4 space-y-3">{requests.map((account) => {
        const hire = hiresById.get(account.promotionCandidateId ?? "");
        const eligible = !!hire?.hired_at && hire.name.trim() === account.name.trim() && (!hire.email || hire.email.trim().toLowerCase() === account.email.toLowerCase());
        return <article key={account.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4"><div><strong>{account.name || "이름 미입력"}</strong><p className="mt-1 text-sm text-slate-600">{account.email}</p><p className="mt-1 text-xs text-slate-500">{hire ? `채용 기록: ${hire.name} · ${hire.phone} · ${dateLabel(hire.hired_at)}` : "채용 기록 연결 필요"}</p></div><form action={setInstructorAccess}><input type="hidden" name="id" value={account.id}/><input type="hidden" name="action" value="approve"/><button disabled={!eligible} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">확인</button></form></article>;
      })}</div>
      {!accountError && requests.length === 0 && <p className="mt-4 rounded-xl bg-slate-50 p-5 text-sm text-slate-500">대기 중인 요청이 없습니다.</p>}
    </section>
    <p className="text-xs text-slate-500">채용강사는 채용 처리된 지원자 기록입니다. 채용만으로 관리자 로그인 계정이 생성되거나 면접관리 권한이 부여되지는 않습니다.</p>
  </div>;
}
