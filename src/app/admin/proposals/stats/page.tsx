import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";

type Row = {
  section: "all"|"sender"|"owner"|"file"; label: string|null;
  attempts:number; accepted:number; failed:number; unknown:number; sending:number;
  replies:number; open:number; due:number;
};
type Filters = { start?:string; end?:string; kind?:string };
const field = "rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
const rate = (r:Row) => r.accepted ? (100*r.replies/r.accepted).toFixed(1)+"%" : "—";
const groups = [["sender","발송자별 실적"],["file","제안서별 실적"],["owner","현재 담당자별 후속 업무"]] as const;

export default async function Stats({searchParams}:{searchParams:Promise<Filters>}) {
  const {supabase} = await requireAdmin();
  const params = await searchParams;
  const start = String(params.start || "");
  const end = String(params.end || "");
  const kind = params.kind==="sales" || params.kind==="school" ? params.kind : "";
  const invalid = start && end && start>end;
  const {data,error} = invalid ? {data:null,error:true} :
    await supabase.schema("scheduler").rpc("proposal_stats",{p_start:start||null,p_end:end||null,p_kind:kind||null});
  const rows:Row[] = data || [];
  const total = rows.find(r=>r.section==="all");
  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-3xl font-bold">제안서 발송 통계</h1>
      <nav className="flex flex-wrap gap-4 text-sm font-semibold text-indigo-700">
        <Link href="/admin/proposals">제안서 보관함</Link>
        <Link href="/admin/proposals/history">발송 내역</Link>
        <Link href="/admin/proposals/follow-up">회신 및 후속 영업</Link>
        <Link href="/admin/members/transfers">업무 이관 내역</Link>
      </nav>
    </div>
    <form className="flex flex-wrap items-center gap-3 text-sm">
      <label>발송 시작일 <input type="date" name="start" defaultValue={start} className={field}/></label>
      <label>종료일 <input type="date" name="end" defaultValue={end} className={field}/></label>
      <select className={field} name="kind" aria-label="기관 구분" defaultValue={kind}>
        <option value="">전체 기관</option><option value="school">학교</option><option value="sales">영업기관</option>
      </select>
      <button className="rounded-xl bg-indigo-700 px-5 py-2 font-bold text-white">조회</button>
      <Link className={field} href="/admin/proposals/stats">초기화</Link>
    </form>
    {error || !total ? <p role="alert">{invalid ? "시작일이 종료일보다 늦습니다." : "통계를 불러오지 못했습니다. 날짜와 접근 권한을 확인해 주세요."}</p> : <>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {[["발송 시도",total.attempts],["네이버 접수",total.accepted],["회신 확인",total.replies],
          ["회신율",rate(total)],["진행 중인 후속 업무",total.open],["오늘까지 연락",total.due]].map(([name,value])=>
          <div key={name} className="rounded-2xl border border-slate-200 bg-white p-5">
            <dt className="text-sm text-slate-600">{name}</dt>
            <dd className="mt-2 text-3xl font-bold text-indigo-800">{value}</dd>
          </div>)}
      </dl>
      <div className="space-y-1 text-sm text-slate-600">
        <p>발송 실패 {total.failed}건 · 결과 미확인 {total.unknown}건 · 처리 중 {total.sending}건</p>
        <p>한국 시간 기준 발송 건수입니다. 네이버 접수 후 최고관리자가 회신을 확인한 비율을 표시합니다. 수신 여부나 열람 여부는 확인할 수 없습니다.</p>
      </div>
      {!total.attempts ? <p className="rounded-xl bg-white p-6">조회 조건에 해당하는 발송 기록이 없습니다.</p> :
        groups.map(([key,title])=><section key={key} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
          <h2 className="text-xl font-bold">{title}</h2>
          {key==="owner" && <p className="text-sm">선택한 기간에 발송한 건의 현재 상태입니다. 기관을 이관하면 남은 업무와 메모는 새 담당자에게 넘어가고 발송자 실적은 유지됩니다.</p>}
          <div className="overflow-auto">
            <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
              <thead className="bg-slate-50"><tr>
                {(key==="owner" ? ["현재 담당자","접수","종료","진행 중","오늘까지 연락"] :
                  [key==="sender"?"발송자":"제안서","시도","접수","실패","미확인","처리 중","회신","회신율"]).map(h=>
                  <th className="p-3 first:text-left" key={h}>{h}</th>)}
              </tr></thead>
              <tbody>{rows.filter(r=>r.section===key).map((r,i)=><tr className="border-b border-slate-100" key={i}>
                <th className="p-3 text-left">{r.label || "이름 미등록"}</th>
                {(key==="owner" ? [r.accepted,r.accepted-r.open,r.open,r.due] :
                  [r.attempts,r.accepted,r.failed,r.unknown,r.sending,r.replies,rate(r)]).map((v,j)=>
                  <td key={j} className="p-3">{v}</td>)}
              </tr>)}</tbody>
            </table>
          </div>
        </section>)}
    </>}
  </div>;
}
