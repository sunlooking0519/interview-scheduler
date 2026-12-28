import { collectBounces, lastCollection } from "@/server/bounce-sync";
import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin, requireSalesStaff } from "@/server/admin-auth";
import { isAdmin } from "../../../../../lib/supabase/admin-role";

const path = "/admin/proposals/history";
const labels = { bounced: "반송 · 주소 재확인", review: "반송 · 사유 확인", accepted: "발송 접수", sending: "처리 중", failed: "발송 실패", unknown: "결과 미확인" };
const field = "rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold";
type Params = { kind?: string; org?: string; q?: string; status?: string; page?: string; result?: string };
type Entry = {
  id: string; kind: "sales" | "school"; organization_id: string; organization_name: string | null;
  actor_name: string | null; contact_name: string | null; email: string; title: string;
  mail_subject: string | null; mail_body: string | null; started_at: string;
  status: keyof typeof labels; logged: boolean;
};

export const maxDuration = 60;
async function sync() {
  "use server";
  await requireAdmin();
  try {
    await collectBounces();
  } catch {
    redirect(path+"?result=unavailable");
  }
  revalidatePath(path);
}

async function recover(form: FormData) {
  "use server";
  const { supabase } = await requireAdmin();
  const { error } = await supabase.schema("scheduler").rpc("retry_dispatch_activity", { p_id: form.get("id") });
  revalidatePath(path);
  redirect(path + "?result=" + (error ? "failed" : "saved"));
}

export default async function History({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const { user, supabase } = await requireSalesStaff();
  const admin = isAdmin(user);
  const kind = params.kind === "school" || params.kind === "sales" ? params.kind : "";
  const org = kind && params.org && /^[0-9a-f-]{36}$/i.test(params.org) ? params.org : "";
  if (!admin && !org) redirect("/admin/sales");
  const collection = admin ? await lastCollection().catch(() => null) : null;
  const q = (params.q ?? "").trim().slice(0,100);
  const status = params.status && Object.hasOwn(labels, params.status) ? params.status : "";
  const page = Math.max(1,Math.min(100000, Math.trunc(Number(params.page)) || 1));
  const size = 25;
  const href = (n: number) => path + "?" + new URLSearchParams({ kind, org, q, status, page: String(n) });
  const back = org ? "/admin/" + (kind==="school" ? "schools" : "sales") + "/" + org : "/admin/proposals";
  let query = supabase.schema("scheduler").rpc("proposal_history", { p_kind: kind || null, p_org: org || null }, { count: "exact" });
  if (status) query = query.eq("status", status);
  if (q) query = query.ilike(q.includes("@") ? "email" : "organization_name", "%" + q + "%");
  const { data, error, count } = await query.order("started_at", { ascending: false }).order("id")
    .range((page-1)*size,page*size-1);
  return <div className="space-y-5">
    <Link className="font-semibold text-indigo-700" href={back}>← {org ? "상세 화면" : "제안서 보관함"}</Link>
    <header>
      <h1 className="text-3xl font-bold">제안서 발송 내역</h1>
      <p className="mt-2 text-sm text-slate-600">발송 접수는 네이버 메일 서버가 메일을 받았다는 뜻입니다. 수신자의 도착·열람 여부는 확인할 수 없습니다.</p>
    </header>
    {admin && <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5 text-sm">
      <form action={sync} className="flex flex-wrap items-center gap-3">
        <strong>네이버 반송 메일 · 매일 오후 9시 자동 수집</strong>
        <button className={field}>지금 수집</button>
      </form>
      <p>학교 제안서의 수신 주소 오류(550 5.1.1)는 후속관리에 기록하고 해당 주소를 발송에서 제외합니다. 그 외 반송은 사유를 확인해 주세요.</p>
      {!collection || params.result==="unavailable" ? <p role="alert">수집 상태를 확인할 수 없습니다. 서버 설정을 확인해 주세요.</p>
        : !collection.checked_at ? <p>첫 수집 대기 중 · 최근 30일 받은메일함부터 확인합니다.</p>
        : <div role="status">
          <p>최근 실행 {new Date(collection.checked_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})} · 신규 반송 {collection.matched}건 · 연결 불가 {collection.unmatched}건</p>
          {collection.result==="connection" && <p>수집 중단 · 네이버 메일의 IMAP 사용 설정과 앱 비밀번호를 확인한 후 다시 시도하세요.</p>}
          {collection.result==="database" && <p>반송 기록 저장 실패 · 다시 시도하세요.</p>}
          {collection.result==="more" && <p>남은 메일은 다음 실행에 이어집니다. 지금 수집을 누르면 바로 계속합니다.</p>}
          {collection.unmatched>0 && <p>연결하지 못한 반송은 네이버 받은메일함에서 확인하세요.</p>}
        </div>}
    </section>}
    <form action={path} className="flex flex-wrap gap-2">
      {org ? <><input type="hidden" name="org" value={org}/><input type="hidden" name="kind" value={kind}/></>
        : <select className={field} name="kind" aria-label="대상" defaultValue={kind}><option value="">전체 대상</option><option value="school">학교</option><option value="sales">영업기관</option></select>}
      <select className={field} name="status" aria-label="발송 상태" defaultValue={status}>
        <option value="">전체 상태</option>
        {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>
      <input name="q" defaultValue={q} className={field+" min-w-0 flex-1"} placeholder="기관명 또는 @ 포함 이메일" aria-label="기관명 또는 이메일"/>
      <button className={field}>검색</button>
    </form>
    {params.result==="saved" && admin && <p role="status">활동 기록을 복구했습니다. 메일은 다시 보내지 않았습니다.</p>}
    {params.result==="failed" && admin && <p role="alert">활동 기록을 복구하지 못했습니다. 기관이 삭제되었는지 확인하세요.</p>}
    {error ? <p role="alert">내역을 불러오지 못했습니다. 담당 권한을 확인하세요.</p>
      : <p className="text-sm text-slate-600">{count ? `총 ${count}건 · ${page}페이지 · 한국 시간` : "발송 내역이 없습니다."}</p>}
    {(data as Entry[] ?? []).map(row => <article key={row.id} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5 text-sm">
      {row.status === "accepted" && <Link className="font-bold text-indigo-700" href={`/admin/proposals/follow-up?id=${row.id}`}>회신 및 후속 영업 →</Link>}
      <div className="flex flex-wrap items-center gap-3">
        <strong className={row.status==="accepted" ? "text-emerald-700" : "text-amber-800"}>{labels[row.status]}</strong>
        <span>{new Date(row.started_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</span>
        <span>발송자 · {row.actor_name || "미기록"}</span>
      </div>
      <h2 className="break-words text-lg font-bold">{row.mail_subject || row.title}</h2>
      <p className="break-all">{row.kind==="school" ? "학교" : "영업기관"} · {row.organization_name || "기관명 미기록"} · {row.contact_name || "담당자"} · {row.email}</p>
      <p>첨부 제안서 · {row.title}</p>
      {row.status==="unknown" && <p>중복 발송을 막기 위해 재발송 전 관리자에게 확인하세요.</p>}
      {row.status==="accepted" && (row.logged ? <p className="text-emerald-800">활동 기록 완료</p> :
        <div className="text-amber-800">활동 기록 확인 필요
          {admin && <form action={recover}><input type="hidden" name="id" value={row.id}/><button className={field}>활동 기록만 복구</button></form>}
        </div>)}
      {admin && row.mail_body && <details><summary className="cursor-pointer font-semibold text-indigo-700">발송 당시 본문</summary>
        <p className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-4">{row.mail_body}</p></details>}
    </article>)}
    <nav className="flex gap-2">{page>1 && <Link className={field} href={href(page-1)}>이전</Link>}
      {(count ?? 0)>page*size && <Link className={field} href={href(page+1)}>다음</Link>}</nav>
  </div>;
}
