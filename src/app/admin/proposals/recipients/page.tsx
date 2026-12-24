import Pending from "./pending";
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/server/admin-auth";

const path = "/admin/proposals/recipients";
const labels = { pending: "승인 대기", approved: "승인 완료", rejected: "반려", blocked: "승인 불가", all: "전체" };
type Params = { state?: string; q?: string; page?: string; result?: string };
type Entry = {
  revision: string; organization_id: string; kind: "school" | "sales";
  organization: string; contact: string | null; email: string;
  state: "pending" | "approved" | "rejected"; blocked: "internal" | "invalid" | null;
  reviewer: string | null; reviewed_at: string | null;
};
const control = "rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold";

function href(state: string, q: string, page = 1) {
  return path + "?" + new URLSearchParams({ state, q, page: String(page) });
}

async function decide(state: string, q: string, page: number, form: FormData) {
  "use server";
  const { supabase } = await requireAdmin();
  const { error } = await supabase.schema("scheduler").rpc("review_proposal_recipient", {
    p_revision: form.get("revision"), p_decision: form.get("decision"),
  });
  if (!error) revalidatePath("/admin", "layout");
  redirect(href(state, q, page) + "&result=" + (error ? "failed" : "saved"));
}

async function approve(ids: string[]) {
  "use server";
  const { supabase } = await requireAdmin();
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string")) return null;
  const { data, error } = await supabase.schema("scheduler").rpc("approve_proposal_recipients", { p_revisions: ids });
  if (error || typeof data !== "number") return null;
  revalidatePath("/admin", "layout");
  return data;
}

export default async function Recipients({ searchParams }: { searchParams: Promise<Params> }) {
  const { supabase } = await requireAdmin();
  const params = await searchParams;
  const q = (params.q ?? "").trim().slice(0, 100);
  const state = params.state && Object.hasOwn(labels, params.state) ? params.state : "pending";
  const page = Math.max(1, Math.min(100000, Math.trunc(Number(params.page)) || 1));
  const size = 25;
  const db = supabase.schema("scheduler");
  async function loadRows() {
    if (state === "pending") {
      const { data, error } = await db.rpc("pending_proposal_recipients", { p_query: q });
      const rows = ((data ?? []) as Entry[]).filter(r => r.state === "pending" && !r.blocked);
      return { data: rows, error, count: rows.length };
    }
    let query = db.rpc("list_proposal_recipients", {}, { count: "exact" });
    if (state === "blocked") query = query.not("blocked", "is", null);
    else if (state !== "all") query = query.eq("state", state).is("blocked", null);
    if (q) query = query.ilike(q.includes("@") ? "email" : "organization", "%" + q + "%");
    return query.order("organization").order("email").order("revision")
      .range((page - 1) * size, page * size - 1);
  }
  const { data, error, count } = await loadRows();
  if (state !== "pending" && !error && page > 1 && !data?.length) redirect(href(state, q, Math.max(1, Math.ceil((count ?? 0) / size))));
  const action = decide.bind(null, state, q, page);
  const rows = (data ?? []) as Entry[];
  const card = (row: Entry) => <article key={row.revision} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="min-w-0">
        <p className="text-sm text-slate-600">{row.kind==="school" ? "학교" : "영업기관"} · {row.blocked ? labels.blocked : labels[row.state]}</p>
        <Link className="font-bold text-indigo-700 underline" href={"/admin/"+(row.kind==="school" ? "schools" : "sales")+"/"+row.organization_id}>{row.organization}</Link>
        <p className="break-all">{row.contact || "담당자명 미등록"} · {row.email}</p>
        {row.blocked && <p className="text-sm text-red-700">{row.blocked==="internal" ? "시스템 계정 또는 공식 메일과 일치합니다." : "이메일 형식을 확인하세요."}</p>}
        {row.reviewed_at && <p className="text-xs text-slate-500">{row.reviewer || "관리자"} · {new Date(row.reviewed_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</p>}
      </div>
      <form action={action} className="flex gap-2">
        <input type="hidden" name="revision" value={row.revision}/>
        {row.state==="pending" && !row.blocked && <>
          <button name="decision" value="approved" className="rounded-xl bg-indigo-700 px-5 py-2 text-sm font-semibold text-white">승인</button>
          <button name="decision" value="rejected" className={control}>반려</button>
        </>}
        {row.state!=="pending" && <button name="decision" value="pending" className={control}>{row.state==="approved" ? "승인 취소" : "재검토"}</button>}
      </form>
    </article>;
  return <div className="w-full min-w-0 space-y-5 text-slate-900">
    <Link href="/admin/proposals" className="text-sm font-semibold text-indigo-700">← 제안서 보관함</Link>
    <header>
      <h1 className="text-3xl font-bold">수신 이메일 승인 관리</h1>
      <p className="mt-2 text-sm text-slate-600">기관과 담당자의 실제 이메일을 확인한 뒤 승인하세요. 승인해도 메일이 발송되지 않습니다.</p>
      <p className="text-sm text-slate-600">담당자명, 이메일 또는 기관명이 바뀌면 재승인이 필요합니다. 주소는 학교·기관 상세에서 수정하세요.</p>
    </header>
    <form className="flex flex-wrap gap-2" action={path}>
      <input type="hidden" name="state" value={state}/>
      <input name="q" aria-label="기관명 또는 이메일 검색" placeholder="기관명 또는 @ 포함 이메일" maxLength={100} defaultValue={q} className={control+" min-w-0 flex-1"}/>
      <button className={control}>검색</button><Link className={control} href={path}>초기화</Link>
    </form>
    <nav className="flex flex-wrap gap-2" aria-label="승인 상태">
      {Object.entries(labels).map(([key,label]) => <Link key={key} href={href(key,q)}
        aria-current={state===key ? "page" : undefined}
        className={control+" aria-[current=page]:bg-indigo-700 aria-[current=page]:text-white"}>{label}</Link>)}
    </nav>
    {params.result==="saved" && <p role="status" className="text-emerald-800">처리 결과를 저장했습니다.</p>}
    {(error || params.result==="failed") && <p role="alert" className="text-red-700">{error ? "목록을 불러오지 못했습니다." : "저장하지 못했습니다. 주소와 최신 승인 상태를 다시 확인하세요."}</p>}
    {state === "pending" ? !error && <Pending key={q} query={q} size={size} approve={approve}
      entries={rows.map(row => ({ revision: row.revision, email: row.email, card: card(row) }))}/> : <>
    {!error && <p className="text-sm text-slate-600">총 {count ?? 0}건 · {page}페이지</p>}
    {rows.map(card)}
    <div className="flex gap-2">
      {page>1 && <Link className={control} href={href(state,q,page-1)}>이전</Link>}
      {(count ?? 0)>page*size && <Link className={control} href={href(state,q,page+1)}>다음</Link>}
    </div>
    </>}
  </div>;
}
