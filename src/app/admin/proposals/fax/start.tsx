"use client";

import { schoolLevels } from "@/features/admin/school-filters";
import { useState } from "react";
import { ProposalPicker, type Proposal } from "../../sales/fax/proposals";

export type Destination = { kind: "school" | "sales"; id: string; name: string; fax: string; level: string | null; area: string };
const panel = "space-y-4 rounded-2xl border border-slate-200 bg-white p-5";
const field = "min-w-0 rounded-xl border border-slate-300 bg-white p-3 text-sm";

export function StartFax({files, destinations}: { files: Proposal[]; destinations: Destination[] }) {
  const [ids,select] = useState<string[]>([]);
  const [kind,filter] = useState("");
  const [level,setLevel] = useState("");
  const [query,search] = useState("");
  const [selected,choose] = useState<Destination | null>(null);
  const [limit,show] = useState(20);
  const term = query.trim().toLowerCase();
  const matches = destinations.filter(d => (!kind || d.kind === kind) &&
    (!level || (schoolLevels.find(value => value === d.level) ?? "기타") === level) &&
    (d.name+" "+d.area).toLowerCase().includes(term));
  const label = (d: Destination) => (d.kind === "school" ? "학교" : "영업기관")+" · "+d.name+(d.area ? " · "+d.area : "")+" · 팩스 "+d.fax;
  return <form className="space-y-4" action="/admin/sales/fax" method="get">
    <section className={panel}>
      <ProposalPicker files={files} ids={ids} select={select}/>
      <input type="hidden" name="files" value={ids.join(",")}/>
    </section>
    <section className={panel}>
      <h2 className="font-bold">수신 기관 선택</h2>
      <p className="text-sm text-slate-600">팩스번호가 등록된 학교와 영업기관만 표시합니다.</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <select aria-label="기관 구분" className={field} value={kind}
          onChange={e=>{filter(e.target.value); setLevel(""); choose(null); show(20);}}>
          <option value="">전체</option><option value="school">학교</option><option value="sales">영업기관</option>
        </select>
        {kind === "school" && <select aria-label="학교급" className={field} value={level}
          onChange={e=>{setLevel(e.target.value); choose(null); show(20);}}>
          <option value="">학교급 전체</option>
          {schoolLevels.map(value => <option key={value}>{value}</option>)}
          <option value="기타">기타</option>
        </select>}
        <input className={field+" sm:flex-1"} type="search" aria-label="기관명 또는 지역 검색" placeholder="기관명 또는 지역 검색"
          value={query} onChange={e=>{search(e.target.value); choose(null); show(20);}}/>
      </div>
      <p className="text-sm text-slate-600" role="status">{matches.length ? matches.length+"곳" : "검색 결과가 없습니다."}</p>
      <div className="max-h-64 divide-y divide-slate-100 overflow-auto">
        {matches.slice(0,limit).map(d=><label key={d.kind+d.id} className="flex cursor-pointer gap-2 rounded-lg p-3 text-sm has-checked:bg-indigo-50">
          <input type="radio" className="accent-indigo-700" name="org" required value={d.id}
            checked={selected===d} onChange={()=>choose(d)}/>{label(d)}
        </label>)}
        {matches.length>limit && <button type="button" className="w-full p-3 font-semibold text-indigo-700" onClick={()=>show(limit+20)}>더 보기</button>}
      </div>
      <input type="hidden" name="kind" value={selected?.kind ?? ""}/>
    </section>
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-indigo-50 p-4">
      <strong className="text-sm">{ids.length}개 선택 · {selected ? label(selected) : "수신 기관을 선택하세요"}</strong>
      <button disabled={!selected || !ids.length} className="rounded-xl bg-indigo-700 px-4 py-3 font-semibold text-white disabled:opacity-40">팩스번호 및 표지 확인 →</button>
    </div>
  </form>;
}
