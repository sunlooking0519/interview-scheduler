import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";

export const dynamic = "force-dynamic";
const path = "/admin/members/transfers";
const pageSize = 20;
const date = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" });
const failures: Record<string, string> = {
  SLOT_CLOSED: "인수자의 미개방 시간이 있어 전체 이관을 취소했습니다.",
  SLOT_BOOKED: "이미 예약된 시간이 있어 전체 이관을 취소했습니다.",
  INTERVIEW_CHANGED: "예약 상태·담당자·시간이 바뀌었거나 시작 시간이 지났습니다. 다시 확인하세요.",
  MERGE_FAILED: "병합을 취소했습니다. 연결된 자료와 이관 내역을 확인해 주세요.",
  DUPLICATE_ORGANIZATION: "인수자에게 동명 기관이 있어 전체 이관을 중단했습니다.",
  ASSIGNMENT_CHANGED: "기존 담당자가 변경되었습니다. 대상을 다시 선택하세요.",
  ASSIGNMENT_FAILED: "담당자 변경을 완료하지 못했습니다.",
};
const types: Record<string, string> = { school: "학교", sales_organization: "영업기관", interview: "면접" };

type Verification = {
  expected: number; recorded: number; matched: number; changed: number;
  missing: number; merged: number; active: boolean;
};

function VerificationPanel({ report }: { report: Verification | null }) {
  if (!report) return <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
    현재 배정을 확인할 수 없습니다. 이관 기록은 아래에서 확인하세요.
  </p>;
  const matches = report.expected === report.recorded && report.recorded === report.matched;
  const ok = matches && report.active;
  return <section className={`rounded-xl p-4 ${ok ? "bg-emerald-50 text-emerald-950" : "bg-amber-50 text-amber-950"}`}>
    <h3 className="font-semibold">현재 배정 확인 · {ok ? "인수자와 모두 일치" : "확인 필요"}</h3>
    <p className="mt-1 text-sm">인수자 계정 {report.active ? "활동 중" : "비활성 또는 접근 제한"}</p>
    <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {([["이관 당시", report.expected], ["인수자 일치", report.matched],
         ["변경·미배정", report.changed], ["대상 없음", report.missing]] as const).map(([label, count]) =>
        <div className="rounded-lg bg-white/75 p-3" key={label}>
          <dt className="text-xs">{label}</dt><dd className="mt-1 text-lg font-bold">{count}건</dd>
        </div>)}
    </dl>
    {report.merged > 0 && <p className="mt-2 text-sm">병합된 기관은 인수자에게 남은 기관을 기준으로 확인했습니다.</p>}
    {report.recorded !== report.expected && <p role="alert">이관 당시 건수와 상세 기록 수가 다릅니다.</p>}
    {!matches && <p className="mt-2 text-sm">이관 이후 재배정, 병합 또는 삭제된 대상이 있는지 확인하세요.</p>}
  </section>;
}

function HistoryError() {
  return <p role="alert" className="rounded-xl bg-amber-50 p-4 text-amber-900">
    이관 내역을 불러오지 못했습니다. 조회 권한과 work-transfer-history-migration.sql 적용 여부를 확인하세요.
  </p>;
}

function Pages({ page, count, id }: { page: number; count: number; id?: string }) {
  const href = (n: number) => `${path}?page=${n}${id ? "&id=" + id : ""}`;
  return <nav aria-label="페이지 이동" className="flex justify-center gap-5 text-sm text-indigo-700">
    {page > 1 && <Link href={href(page - 1)}>← 이전</Link>}
    <span className="text-slate-600">총 {count}건 · {page}페이지</span>
    {page * pageSize < count && <Link href={href(page + 1)}>다음 →</Link>}
  </nav>;
}

export default async function TransfersPage({ searchParams }: {
  searchParams: Promise<{ id?: string; page?: string }>;
}) {
  const { supabase } = await requireAdmin();
  const { id, page: raw } = await searchParams;
  const page = raw && /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : 1;
  const start = (page - 1) * pageSize;
  const db = supabase.schema("scheduler");
  const query = db.from("work_transfers").select("*", { count: "exact" });
  const history = id ? await query.eq("id", id)
    : await query.order("transferred_at", { ascending: false }).order("id", { ascending: false })
      .range(start, start + pageSize - 1);
  const items = id && history.data?.length ? await db.from("work_transfer_items")
    .select("entity_type,entity_id,entity_name", { count: "exact" }).eq("transfer_id", id)
    .order("entity_type").order("entity_id").range(start, start + pageSize - 1) : null;

  const verification = id && history.data?.[0]?.status === "completed"
    ? await db.rpc("verify_work_transfer", { p_id: id }) : null;

  return <div className="mx-auto max-w-4xl space-y-5">
    <Link className="text-sm font-semibold text-indigo-700" href={id ? path : "/admin/members"}>
      ← {id ? "이관 내역" : "강사 관리"}
    </Link>
    <h1 className="text-2xl font-bold">업무 이관 {id ? "상세" : "내역"}</h1>
    <Link className="text-sm font-bold text-indigo-700" href="/admin/proposals/stats">담당자별 제안서 후속 업무 확인 →</Link>
    {history.error ? <HistoryError /> : !history.data.length ?
      <p className="rounded-xl bg-slate-50 p-6">{id ? "해당 이관 내역을 찾을 수 없습니다." : "표시할 이관 내역이 없습니다."}</p>
      : history.data.map(row => <article key={row.id} className="space-y-3 break-words rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap justify-between gap-2">
          <h2 className="font-bold">{row.from_name} → {row.to_name}</h2>
          {row.status === "completed" ? <span className="text-emerald-700">완료</span>
            : <span className="text-rose-700">실패 · {failures[row.failure_code] ?? row.failure_code}</span>}
        </div>
        <p className="text-sm text-slate-600">{date.format(new Date(row.transferred_at))} · 처리자 {row.operator_name} · {row.reason}</p>
        {row.retry_of && <Link className="block text-sm text-indigo-700 underline" href={path + "?id=" + row.retry_of}>이전 실패 내역 보기</Link>}
        {id ? <>
          <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm">{row.memo || "인수인계 메모 없음"}</p>
          {verification && <VerificationPanel report={verification.error ? null : verification.data} />}
          <h3 className="font-semibold">이관 대상 {row.item_count}건</h3>
          {items?.error ? <HistoryError /> : <ul className="divide-y divide-slate-100">
            {items?.data?.map(item => <li key={item.entity_type + item.entity_id} className="py-3 text-sm">
              {types[item.entity_type]} · {item.entity_name}
              <span className="block text-xs text-slate-500">{item.entity_id}</span>
            </li>)}
          </ul>}
        </> : <Link className="block text-sm font-semibold text-indigo-700" href={path + "?id=" + row.id}>대상 {row.item_count}건 및 메모 보기 →</Link>}
      </article>)}
    {!history.error && !items?.error && (items || !id) && <Pages page={page} count={(items ?? history).count ?? 0} id={id} />}
  </div>;
}
