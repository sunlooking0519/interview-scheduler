import Link from "next/link";
import { redirect } from "next/navigation";
import { isAdmin } from "../../../../../lib/supabase/admin-role";
import { requireSalesStaff } from "@/server/admin-auth";
import { extractFax } from "@/features/admin/sales-card-ocr";
import { Fax, type Workspace } from "./fax";

const path = "/admin/sales/fax";

async function update(kind: string, org: string, job: string, form: FormData) {
  "use server";
  const { supabase } = await requireSalesStaff();
  const db = supabase.schema("scheduler");
  const action = form.get("action");
  const number = String(form.get("number") ?? "").replace(/[\s()-]/g, "");
  const args = { p_kind: kind, p_org: org, p_number: number };
  const home = path + "?" + new URLSearchParams({ kind, org });
  if (action === "prepare") {
    const { data, error } = await db.rpc("prepare_fax", {
      ...args, p_files: form.getAll("pdf"), p_cover: form.has("cover"),
      p_recipient: String(form.get("recipient") ?? "").trim(),
    });
    if (!error && data) redirect(path + "?job=" + data);
    redirect(home + "&result=changed");
  }
  if (action === "save") {
    const { error } = await db.rpc("save_fax_number", args);
    const files = String(form.get("files") || "").slice(0,147);
    redirect(home + "&files=" + encodeURIComponent(files) + (error ? "&result=error" : "&result=saved"));
  }
  if (job && (action === "sent" || action === "failed")) {
    const { error } = await db.rpc("record_fax", { p_job: job, p_result: action });
    redirect(home + (error ? "&result=expired" : "&result=recorded"));
  }
}

const messages: Record<string,string> = {
  saved: "팩스번호를 저장했습니다.", recorded: "직접 확인한 발송 결과를 기록했습니다.",
  expired: "이미 기록했거나 준비 시간이 만료되었습니다. 이력을 확인하세요.",
  error: "저장하지 못했습니다. 팩스번호와 권한을 확인하세요.",
  changed: "저장된 번호와 사용 가능한 제안서를 확인하고 다시 준비하세요.",
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string,string>> }) {
  const { supabase, user } = await requireSalesStaff();
  const { kind, org, job, result, files } = await searchParams;
  const { data, error } = await supabase.schema("scheduler").rpc("fax_workspace", {
    p_kind: kind || null, p_org: org || null, p_job: job || null,
  });
  if (error || !data) return <section className="space-y-4">
    <h1 className="text-xl font-bold">팩스 준비 화면을 열 수 없습니다.</h1>
    <p>준비한 계정으로 로그인했는지 확인하세요. 30분이 지났거나 자료가 변경된 경우 기관 상세에서 다시 준비하세요.</p>
    <Link href="/admin" className="underline">관리자 홈</Link>
  </section>;
  const w: Workspace = data;
  if (w.job) {
    w.pickerProject = process.env.GOOGLE_CLIENT_ID?.match(/^(\d+)-/)?.[1];
    const {data:pref,error:prefError}=await supabase.schema("scheduler").from("fax_drive_preferences")
      .select("folder_id,folder_name,link_editable").eq("owner_id",user.id).maybeSingle();
    if(prefError) w.driveUnavailable=true;
    else if(pref) w.driveFolder={id:pref.folder_id,name:pref.folder_name,linkEditable:pref.link_editable};
  }
  const suggestions = new Set<string>();
  if (w.kind === "sales" && !w.job) {
    const { data: cards } = await supabase.schema("scheduler").from("sales_business_cards")
      .select("ocr_text").eq("organization_id", w.org).order("created_at", {ascending:false}).limit(30);
    for (const card of cards ?? []) {
      const candidate = extractFax(card.ocr_text || "");
      if (candidate && candidate !== w.number) suggestions.add(candidate);
    }
  }
  const home = path + "?" + new URLSearchParams({kind:w.kind, org:w.org});
  return <div className="w-full min-w-0 space-y-5 text-slate-900">
    <Link className="font-semibold text-indigo-700" href={`/admin/${w.kind==="school"?"schools":"sales"}/${w.org}`}>← 기관 상세</Link>
    {isAdmin(user) && <Link className="ml-4 font-semibold text-indigo-700" href="/admin/proposals/fax">다른 기관에 팩스 발송 →</Link>}
    <h1 className="break-words text-2xl font-bold">{w.organization} · 팩스</h1>
    {Object.hasOwn(messages,result) && <p role="status" className="rounded-xl bg-indigo-50 p-3">{messages[result]}</p>}
    <Fax owner={user.id} files={typeof files === "string" ? files : ""} key={job || home + w.number + files} workspace={w} suggestions={[...suggestions]} action={update.bind(null,w.kind,w.org,job || "")}/>
    {job && <Link href={home} className="block text-indigo-700 underline">번호와 자료 다시 선택</Link>}
    <section className="space-y-3">
      <h2 className="font-bold">팩스 발송 이력 · 최근 30건 (직접 기록)</h2>
      {!w.history.length && <p className="text-sm">기록된 결과가 없습니다.</p>}
      {w.history.map((h,i) => <article key={i} className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
        <strong>{h.result==="sent"?"발송 성공":"발송 실패"} · {h.number} · {h.recipient || "담당자"}</strong>
        <p>{h.cover && "표지 · "}{h.files.map(f=>f.title).join(" · ")}</p>
        <time>{new Date(h.recorded_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</time>
      </article>)}
    </section>
  </div>;
}
