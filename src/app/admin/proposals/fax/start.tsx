"use client";

import { schoolLevels } from "@/features/admin/school-filters";
import { useState } from "react";
import { ProposalPicker, type Proposal } from "../../sales/fax/proposals";

export type Destination = { contact?:string; kind: "school" | "sales"; id: string; name: string; fax: string; level: string | null; area: string };
const panel = "space-y-4 rounded-2xl border border-slate-200 bg-white p-5";
const field = "min-w-0 rounded-xl border border-slate-300 bg-white p-3 text-sm";

export function StartFax({files, destinations, begin}: { begin:(rows:Destination[],files:string[],index:number)=>void; files: Proposal[]; destinations: Destination[] }) {
  const [ids,select] = useState<string[]>([]);
  const [kind,filter] = useState("");
  const [level,setLevel] = useState("");
  const [query,search] = useState("");
  const [selected,choose] = useState<Set<string>>(new Set());
  const [limit,show] = useState(20);
  const term = query.trim().toLowerCase();
  const matches = destinations.filter(d => (!kind || d.kind === kind) &&
    (!level || (schoolLevels.find(value => value === d.level) ?? "기타") === level) &&
    (d.name+" "+d.area).toLowerCase().includes(term));
  const picked = matches.filter(d => selected.has(d.kind+d.id));
  const all = matches.length > 0 && picked.length === matches.length;
  const label = (d: Destination) => (d.kind === "school" ? "학교" : "영업기관")+" · "+d.name+(d.area ? " · "+d.area : "")+" · 팩스 "+d.fax;
  return <form onSubmit={e=>{if (picked.length !== 1 || !ids.length) e.preventDefault();}} className="space-y-4" action="/admin/sales/fax" method="get">
    <section className={panel}>
      <ProposalPicker files={files} ids={ids} select={select}/>
      <input type="hidden" name="files" value={ids.join(",")}/>
    </section>
    <section className={panel}>
      <h2 className="font-bold">수신 기관 선택</h2>
      <p className="text-sm text-slate-600">팩스번호가 등록된 학교와 영업기관만 표시합니다.</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <select aria-label="기관 구분" className={field} value={kind}
          onChange={e=>{filter(e.target.value); setLevel(""); choose(new Set()); show(20);}}>
          <option value="">전체</option><option value="school">학교</option><option value="sales">영업기관</option>
        </select>
        {kind === "school" && <select aria-label="학교급" className={field} value={level}
          onChange={e=>{setLevel(e.target.value); choose(new Set()); show(20);}}>
          <option value="">학교급 전체</option>
          {schoolLevels.map(value => <option key={value}>{value}</option>)}
          <option value="기타">기타</option>
        </select>}
        <input className={field+" sm:flex-1"} type="search" aria-label="기관명 또는 지역 검색" placeholder="기관명 또는 지역 검색"
          value={query} onChange={e=>{search(e.target.value); choose(new Set()); show(20);}}/>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="rounded-lg border border-indigo-200 px-3 py-2 text-sm font-semibold text-indigo-700 disabled:opacity-40"
          disabled={!matches.length} onClick={()=>choose(new Set(all ? [] : matches.map(d=>d.kind+d.id)))}>
          {all ? "전체 해제" : "전체 선택"}
        </button>
        <p className="text-sm text-slate-600" role="status">{matches.length ? matches.length+"곳 중 "+picked.length+"곳 선택" : "검색 결과가 없습니다."}</p>
      </div>
      <div className="max-h-64 divide-y divide-slate-100 overflow-auto">
        {matches.slice(0,limit).map(d=><label key={d.kind+d.id} className="flex cursor-pointer gap-2 rounded-lg p-3 text-sm has-checked:bg-indigo-50">
          <input type="checkbox" className="accent-indigo-700" checked={selected.has(d.kind+d.id)}
            onChange={e=>{
              const next = new Set(selected);
              if (e.target.checked) next.add(d.kind+d.id);
              else next.delete(d.kind+d.id);
              choose(next);
            }}/>{label(d)}
        </label>)}
        {matches.length>limit && <button type="button" className="w-full p-3 font-semibold text-indigo-700" onClick={()=>show(limit+20)}>더 보기</button>}
      </div>
    </section>
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-indigo-50 p-4">
      <strong className="text-sm">제안서 {ids.length}개 · 수신 기관 {picked.length}곳</strong>
      {picked.length <= 1 && <>
        <input type="hidden" name="kind" value={picked[0]?.kind ?? ""}/>
        <input type="hidden" name="org" value={picked[0]?.id ?? ""}/>
        <button disabled={!picked.length || !ids.length} className="rounded-xl bg-indigo-700 px-4 py-3 font-semibold text-white disabled:opacity-40">팩스번호 및 표지 확인 →</button>
      </>}
    </div>
    {picked.length > 1 && <section className={panel}>
      <h2 className="font-bold">기관별 팩스번호 및 표지 확인</h2>
      {ids.length ? <>
        <button type="button" onClick={()=>begin(picked,ids,0)} className="rounded-xl bg-indigo-700 px-4 py-3 font-semibold text-white">
          선택한 {picked.length}곳 순차 작업 시작 →
        </button>
        <p className="text-sm text-slate-600">아래 순서로 진행합니다. 작업 화면에서 전체 PDF를 한 번에 저장할 수 있습니다.</p>
        {picked.map((d,i)=><button type="button" key={d.kind+d.id}
          className="flex w-full flex-wrap justify-between gap-2 rounded-lg border border-slate-200 p-3 text-left text-sm hover:bg-indigo-50"
          onClick={()=>begin(picked,ids,i)}>
          {i+1}. {label(d)}<strong className="text-indigo-700">여기서 시작 →</strong>
        </button>)}
      </> : <p>먼저 제안서를 선택하세요.</p>}
    </section>}
  </form>;
}
