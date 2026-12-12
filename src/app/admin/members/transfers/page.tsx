import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";

export const dynamic = "force-dynamic";
const path = "/admin/members/transfers";
const pageSize = 20;
const date = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" });
const failures: Record<string, string> = {
  MERGE_FAILED: "병합을 취소했습니다. 연결된 자료와 이관 내역을 확인해 주세요.",
  DUPLICATE_ORGANIZATION: "인수자에게 동명 기관이 있어 전체 이관을 중단했습니다.",
  ASSIGNMENT_CHANGED: "기존 담당자가 변경되었습니다. 대상을 다시 선택하세요.",
  ASSIGNMENT_FAILED: "담당자 변경을 완료하지 못했습니다.",
};
const types: Record<string, string> = { school: "학교", sales_organization: "영업기관", interview: "면접" };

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

  return <div className="mx-auto max-w-4xl space-y-5">
    <Link className="text-sm font-semibold text-indigo-700" href={id ? path : "/admin/members"}>
      ← {id ? "이관 내역" : "강사 관리"}
    </Link>
    <h1 className="text-2xl font-bold">업무 이관 {id ? "상세" : "내역"}</h1>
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
