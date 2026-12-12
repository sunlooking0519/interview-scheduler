import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireSalesStaff } from "@/server/admin-auth";
import { isAdmin } from "../../../../../lib/supabase/admin-role";

const path = "/admin/proposals/follow-up";
const field = "rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const zone = {timeZone:"Asia/Seoul"};
type State = { due:string|null; replied:boolean };
type Item = State & {
  id:string; version:string; kind:string; org:string; name:string; title:string;
  contact:string|null; email:string; sent:string;
  records:(State & {editor:string; at:string; note:string})[];
};
type Params = {q?:string; tab?:string; result?:string; id?:string};

async function save(back:string, form:FormData) {
  "use server";
  const {supabase} = await requireSalesStaff();
  const due = form.get("due");
  const closed = form.has("closed");
  if (!closed && !due) redirect(back+"&result=date");
  const {error} = await supabase.schema("scheduler").rpc("save_proposal_followup",{
    p_id:form.get("id"), p_version:form.get("version"), p_replied:form.get("reply")==="yes",
    p_due:closed ? null : due, p_note:form.get("note"),
  });
  revalidatePath(path);
  redirect(back+"&result="+(error ? error.code==="40001" ? "conflict" : "failed" : "saved"));
}

export default async function FollowUp({searchParams}:{searchParams:Promise<Params>}) {
  const {supabase,user} = await requireSalesStaff();
  const admin = isAdmin(user);
  const {data,error} = await supabase.schema("scheduler").rpc("proposal_followup_list");
  if (error) return <p>후속 영업 목록을 불러오지 못했습니다. 새로고침해 주세요.</p>;
  const {q="",tab="all",result,id=""} = await searchParams;
  const today = new Date().toLocaleDateString("sv-SE",zone);
  const rows = (data as Item[]).filter(r => (!id || r.id===id) &&
    [r.name,r.email,r.contact,r.title].join(" ").toLowerCase().includes(String(q).trim().toLowerCase()))
    .sort((a,b)=>(a.due || "z").localeCompare(b.due || "z"));
  const views = [
    {key:"all",name:"전체",items:rows},
    {key:"due",name:"오늘까지 연락",items:rows.filter(r=>r.due && r.due<=today)},
    {key:"waiting",name:"회신 대기",items:rows.filter(r=>r.due && !r.replied)},
    {key:"reply",name:"회신 확인",items:rows.filter(r=>r.due && r.replied)},
    {key:"done",name:"종료",items:rows.filter(r=>!r.due)},
  ];
  const current = views.find(v=>v.key===tab) || views[0];
  const url = (key:string) => path+"?"+new URLSearchParams({tab:key,q,id});
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-bold">회신 및 후속 영업</h1>
      {admin && <a className={field} href="https://mail.naver.com/" rel="noreferrer" target="_blank">네이버 메일 열기 ↗</a>}
    </div>
    <p className="text-sm">발송 접수 3일 후를 첫 연락일로 표시합니다. 최고관리자가 공식 메일함에서 회신을 확인하고 직접 기록합니다. 자동 발송은 없습니다.</p>
    <form className="flex flex-wrap gap-2">
      <input type="hidden" name="tab" value={current.key}/>
      <input name="q" defaultValue={q} aria-label="검색" placeholder="기관명, 담당자, 이메일, 제안서" className={field+" min-w-0 flex-1"}/>
      <button className={field}>검색</button><Link className={field} href={path}>전체 보기</Link>
    </form>
    <nav className="flex flex-wrap gap-2">{views.map(v=><Link key={v.key} href={url(v.key)}
      className={current===v ? "rounded-xl bg-indigo-700 px-3 py-2 text-sm text-white" : field}>{v.name} · {v.items.length}</Link>)}</nav>
    {result && <p role="status" className="rounded-xl bg-indigo-50 p-4">{result==="saved" ? "저장했습니다." :
      result==="conflict" ? "다른 담당자가 먼저 수정했습니다. 최신 기록을 확인해 주세요." :
      result==="date" ? "다음 연락일을 지정하거나 종료를 선택해 주세요." : "저장하지 못했습니다. 권한과 입력값을 확인해 주세요."}</p>}
    {!current.items.length && <p className="rounded-xl bg-white p-6">해당하는 발송 건이 없습니다.</p>}
    {current.items.map(r=><article key={r.id+r.version} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link className="text-lg font-bold text-indigo-700" href={"/admin/"+(r.kind==="school"?"schools":"sales")+"/"+r.org}>{r.name} ↗</Link>
        <strong className={r.due && r.due<=today ? "text-red-700":"text-slate-700"}>
          {r.replied?"회신 확인":"회신 미확인"} · {!r.due?"종료":r.due<today?"연락 지연 · "+r.due:r.due===today?"오늘 연락":"다음 연락 "+r.due}
        </strong>
      </div>
      <p className="break-all">{r.contact || "담당자"} · {r.email} · {r.title} · {new Date(r.sent).toLocaleString("ko-KR",zone)} 발송 접수</p>
      {r.records.length>0 && <details>
        <summary className="cursor-pointer break-words font-semibold">기록 {r.records.length}건 · {r.records[0].note || "상태 변경"}</summary>
        {r.records.map((entry,i)=><p key={i} className="break-words border-b py-2">{new Date(entry.at).toLocaleString("ko-KR",zone)} · {entry.editor} · {entry.replied?"회신 확인":"회신 미확인"} · {entry.due || "종료"} · {entry.note}</p>)}
      </details>}
      <details>
        <summary className="cursor-pointer font-bold text-indigo-700">{r.due?"후속 기록 추가":"후속 영업 재개"}</summary>
        <form className="mt-3 flex flex-wrap items-center gap-3" action={save.bind(null,url(current.key))}>
          <input type="hidden" name="id" value={r.id}/><input type="hidden" name="version" value={r.version}/>
          {admin ? <label><input type="checkbox" name="reply" value="yes" defaultChecked={r.replied}/> 회신 확인</label>
            : <input type="hidden" name="reply" value={r.replied?"yes":"no"}/>}
          <label>다음 연락일 <input className={field} type="date" name="due" defaultValue={r.due || ""}/></label>
          <label><input type="checkbox" name="closed"/> 종료 (연락일 해제)</label>
          <input className={field+" min-w-0 grow"} name="note" maxLength={500} aria-label="공유 메모" placeholder="담당 강사와 공유할 메모"/>
          <button className="rounded-xl bg-indigo-700 px-5 py-2 font-bold text-white">저장</button>
        </form>
      </details>
    </article>)}
  </div>;
}
