import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";
import { isBookingDate, koreaToday } from "@/features/booking/dates";

export const dynamic = "force-dynamic";

const base = "/admin/members/performance";
const roles: Record<string, string> = {
  admin: "최고관리자", super_admin: "최고관리자", instructor: "활동 중",
  on_leave: "휴직", resigned: "퇴사", pending: "승인 대기",
};
type Row = { id: string | null; name: string; role: string; counts: Record<string, number> };
type Report = { trackingStart: string; rows: Row[] };
const work = { schools: "배정 학교", organizations: "영업기관", upcoming: "예정 면접" };
const performance = { school: "학교 활동", registered: "기관 등록", visit: "영업 방문", call: "영업 전화",
  email: "영업 이메일", other: "기타 영업", card: "명함 등록", won: "영업 성사", hired: "채용" };
const transfers = { sent: "인계", received: "인수" };
const field = "block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const number = (n: number) => n.toLocaleString("ko-KR");
const title = (row: Row) => roles[row.role] ?? "기타·미확인";
const key = (row: Row) => row.id ?? "unknown";

function Metrics({ rows, columns, label }: { rows: Row[]; columns: Record<string,string>; label: string }) {
  const keys = Object.keys(columns);
  return <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4">
    <h2 className="mb-3 font-bold text-slate-950">{label}</h2>
    <div className="overflow-x-auto rounded-xl">
      <table aria-label={label} className="w-full whitespace-nowrap text-right text-sm tabular-nums">
        <thead className="bg-slate-100 text-slate-700"><tr>
          <th scope="col" className="sticky left-0 bg-slate-100 px-3 py-3 text-left">담당자</th>
          {keys.map(k => <th scope="col" key={k} className="px-3 py-3">{columns[k]}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-slate-100">{rows.map(row =>
          <tr key={key(row)}>
            <th scope="row" className="sticky left-0 max-w-48 truncate bg-white p-3 text-left font-semibold">
              {row.name}<span className="block text-xs font-normal text-slate-500">{title(row)} {row.id?.slice(0,8)}</span>
            </th>
            {keys.map(k => <td className="px-3 py-2" key={k}>{number(row.counts[k] ?? 0)}</td>)}
          </tr>)}</tbody>
        {rows.length > 1 && <tfoot className="bg-indigo-50 font-semibold text-indigo-900"><tr>
          <th scope="row" className="sticky left-0 bg-indigo-50 p-3 text-left">합계</th>
          {keys.map(k => <td className="px-3 py-3" key={k}>{number(rows.reduce((n,r) => n+(r.counts[k] ?? 0),0))}</td>)}
        </tr></tfoot>}
      </table>
    </div>
  </section>;
}

export default async function Performance({ searchParams }: {
  searchParams: Promise<{ start?: string; end?: string; member?: string }>;
}) {
  const { supabase } = await requireAdmin();
  const { start = "", end = "", member = "" } = await searchParams;
  const today = koreaToday();
  const invalid = (start && !isBookingDate(start)) || (end && !isBookingDate(end)) ||
    (end || today) > today || start > (end || today);
  const result = await supabase.schema("scheduler").rpc("instructor_performance", {
    p_start: invalid ? null : start || null, p_end: invalid ? null : end || null,
  });
  const report: Report | null = result.error ? null : result.data;
  const all = report?.rows ?? [];
  const rows = all.filter(r => !member || key(r) === member);
  const period = (start || "최초 기록") + " ~ " + (end || today);
  const quick = (since: string) => base + "?" + new URLSearchParams({ member, start: since, end: today });
  return <div className="mx-auto max-w-7xl space-y-5">
    <nav className="flex justify-between text-sm font-semibold text-indigo-700">
      <Link href="/admin/members">← 강사 관리</Link>
      <Link href="/admin/members/transfers">이관 내역 →</Link>
    </nav>
    <header className="rounded-2xl bg-slate-950 p-6 text-white">
      <h1 className="text-2xl font-bold">강사별 실적</h1>
      <p className="mt-2 text-sm text-slate-200">이관 전 활동은 기록한 사람에게 남습니다. 휴직·퇴사자도 조회할 수 있습니다.</p>
    </header>
    <form className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm" method="get" key={JSON.stringify([start,end,member])}>
      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto]">
        <label className="min-w-0">담당자<select className={field} name="member" defaultValue={member}>
          <option value="">전체 담당자</option>
          {all.map(r => <option key={key(r)} value={key(r)}>{r.name} · {title(r)} {r.id?.slice(0,8)}</option>)}
        </select></label>
        <label className="min-w-0">시작일<input type="date" className={field} name="start" max={today} defaultValue={start} /></label>
        <label className="min-w-0">종료일<input type="date" className={field} name="end" max={today} defaultValue={end} /></label>
        <button className="rounded-lg bg-indigo-700 px-5 py-2 font-semibold text-white">조회</button>
      </div>
      <div className="flex flex-wrap gap-4 font-semibold text-indigo-700">
        <Link href={quick(today.slice(0,7)+"-01")}>이번 달</Link>
        <Link href={quick(today.slice(0,4)+"-01-01")}>올해</Link>
        <Link href={quick("")}>전체 기간</Link><Link href={base}>초기화</Link>
      </div>
    </form>
    {invalid ? <p role="alert">시작일부터 오늘까지의 유효한 기간을 선택하세요.</p>
      : !report ? <p role="alert">실적을 불러오지 못했습니다. 관리자 권한 및 실적 SQL 적용 여부를 확인하세요.</p>
      : !rows.length ? <p>해당 담당자를 찾을 수 없습니다.</p>
      : <>
        <p className="text-sm text-slate-600">{period} · 한국 시간 · {rows.length}명</p>
        <Metrics rows={rows} columns={performance} label="기간별 활동 실적" />
        <div className="rounded-xl bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          명함 등록과 영업 성사는 {new Date(report.trackingStart).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} 이후부터 집계합니다.
          그 이전 실적은 포함되지 않습니다. 영업 성사는 본인 담당 기관을 처음 성사로 기록한 경우만 셉니다.
        </div>
        <Metrics rows={rows} columns={transfers} label="기간별 업무 이관 · 완료된 대상 수" />
        <Metrics rows={rows} columns={work} label="현재 담당 업무 · 조회 기간과 무관" />
        <details className="rounded-xl border bg-white p-4 text-sm text-slate-600">
          <summary className="cursor-pointer font-bold">집계 기준 보기</summary>
          <ul className="mt-3 list-disc space-y-2 pl-5">
            <li>학교 활동은 삭제되지 않은 상담의 접촉일과 기록자, 영업 활동은 활동일과 작성자를 기준으로 합니다. 자동 상태 변경은 제외합니다.</li>
            <li>기관 등록은 최초 등록자 기준이며 병합 전 원본도 포함합니다. 채용은 채용 처리가 유지된 건의 처리자와 처리일 기준입니다.</li>
            <li>인계·인수는 완료된 학교, 영업기관, 면접의 건수입니다. 같은 업무를 다시 이관하면 각 이관을 따로 셉니다.</li>
            <li>예정 면접은 아직 시작하지 않은 확정 건 중 미채용 건입니다. 기록자가 없는 건은 미확인으로 구분합니다.</li>
          </ul>
        </details>
      </>}
  </div>;
}
