"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { SalesConflicts } from "./sales-conflicts";
import { transferSchools, transferSales, previewSales, type SalesConflict } from "./transfer-action";

type Person = { id: string; name: string };
type Target = { id: string; name: string; region: string; category: string };
const area = (s: Target) => s.region;
const field = "w-full rounded-lg border border-slate-300 bg-white p-2";
const primary = "rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white disabled:opacity-50";

function Confirm({ back, label }: { label: string; back: () => void }) {
  const { pending } = useFormStatus();
  return <div className="flex flex-wrap gap-3">
    <button type="button" disabled={pending} onClick={back}>선택 수정</button>
    <button className={primary} disabled={pending}>{pending ? "처리 중…" : label + " 이관 확정"}</button>
  </div>;
}

export function WorkTransfer({ kind, from, targets, rows }: { kind: "sales" | "school"; from: Person; targets: Person[]; rows: Target[] }) {
  const sales = kind === "sales";
  const label = sales ? "영업기관" : "학교";
  const categoryLabel = sales ? "영업 단계" : "학교급";
  const [region, setRegion] = useState("");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [ids, setIds] = useState(new Set<string>());
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [memo, setMemo] = useState("");
  const [preview, setPreview] = useState(false);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pairs, setPairs] = useState<SalesConflict[]>([]);
  const target = targets.find(t => t.id === to);
  const visible = rows.filter(s => (!region || area(s) === region) &&
    (!category || s.category === category) && s.name.includes(search.trim()));
  const selected = rows.filter(s => ids.has(s.id));
  const review = async () => {
    if (!sales) return setPreview(true);
    setChecking(true);
    setFailed(false);
    try {
      const conflicts = await previewSales(from.id, to, selected.map(row => row.id));
      if (!conflicts) return setFailed(true);
      setPairs(conflicts);
      setPreview(true);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  };
  const toggle = (rows: Pick<Target, "id">[], checked: boolean) => {
    const next = new Set(ids);
    for (const row of rows) {
      if (checked) next.add(row.id);
      else next.delete(row.id);
    }
    setIds(next);
  };

  return <details className="mt-3 rounded-xl border border-indigo-200 bg-white p-3 text-sm">
    <summary className="cursor-pointer font-bold text-indigo-800">{label} 업무 이관 · 배정 {rows.length}곳</summary>
    <p className="mt-2 text-sm text-slate-600">제안서 발송 내역과 후속 연락일, 공유 메모도 새 담당자가 이어받습니다. 기존 발송자 실적은 유지됩니다.</p>
    {!targets.length ? <p className="mt-3">인계받을 활동 중인 강사가 없습니다.</p> :
      preview && target && pairs.length ? <div>
        <p className="mt-3">{from.name} → {target.name} · 선택 {selected.length}곳 · 중복 제외 시 {selected.length - pairs.length}곳</p>
        <SalesConflicts from={from.id} to={to} pairs={pairs} reason={reason} memo={memo}
          back={() => setPreview(false)} exclude={() => {
            toggle(pairs.map(p => p.source), false);
            setPreview(false);
          }} />
      </div> :
      preview && target ? <form action={sales ? transferSales : transferSchools} className="mt-4 space-y-3">
        <h3 className="font-bold">이관 미리보기 · {selected.length}곳</h3>
        <p>{from.name} → {target.name}</p>
        <p className="whitespace-pre-wrap break-words">{reason}{memo && "\n" + memo}</p>
        <input type="hidden" name="from" value={from.id} />
        <input type="hidden" name="to" value={target.id} />
        <input type="hidden" name="reason" value={reason} />
        <input type="hidden" name="memo" value={memo} />
        <ol className="max-h-64 list-inside list-decimal overflow-auto rounded-lg bg-slate-50 p-3">
          {selected.map(s => <li key={s.id}><input type="hidden" name={kind} value={s.id} />
            {s.name} · {area(s)} · {s.category}</li>)}
        </ol>
        {sales ? <p>명함·연락처·활동 기록·후속 일정을 함께 인계합니다. 최초 등록자와 작성자는 유지됩니다. 같은 이름의 기관이 있으면 전체 이관을 중단합니다.</p> : <p>학교 담당자만 변경됩니다. 기존 상담 기록과 작성자는 유지되며 영업기관과 면접은 이관되지 않습니다.</p>}
        <label className="block"><input type="checkbox" required name="confirm" value="yes" /> 담당자와 {label} {selected.length}곳을 확인했습니다.</label>
        <Confirm label={label} back={() => setPreview(false)} />
      </form> : <fieldset disabled={checking} className="mt-4 space-y-3">
        <label className="block">인계받을 강사
          <select className={field} value={to} onChange={e => setTo(e.target.value)}>
            <option value="">강사 선택</option>
            {targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <div className="grid gap-2 sm:grid-cols-2">
          <select aria-label="지역" className={field} value={region} onChange={e => setRegion(e.target.value)}>
            <option value="">전체 지역</option>
            {[...new Set(rows.map(area))].sort().map(v => <option key={v}>{v}</option>)}
          </select>
          <select aria-label={categoryLabel} className={field} value={category} onChange={e => setCategory(e.target.value)}>
            <option value="">전체 {categoryLabel}</option>
            {[...new Set(rows.map(s => s.category))].map(v => <option key={v}>{v}</option>)}
          </select>
        </div>
        <input aria-label={label + "명 검색"} className={field} placeholder={label + "명 검색"} value={search} onChange={e => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-3 font-semibold text-indigo-700">
          <button type="button" onClick={() => toggle(visible, true)}>검색 결과 {visible.length}곳 전체 선택</button>
          <button type="button" onClick={() => setIds(new Set())}>모두 해제</button>
        </div>
        <div className="max-h-52 divide-y overflow-auto">
          {visible.map(s => <label className="block py-2" key={s.id}>
            <input type="checkbox" checked={ids.has(s.id)} onChange={e => toggle([s], e.target.checked)} /> {s.name} · {area(s)} · {s.category}
          </label>)}
        </div>
        <p>총 {selected.length}곳 선택 · 필터를 바꿔도 선택이 유지됩니다.</p>
        <input className={field} aria-label="이관 사유" placeholder="이관 사유 (필수)" maxLength={100} value={reason} onChange={e => setReason(e.target.value)} />
        <textarea className={field} aria-label="인수인계 메모" placeholder="인수인계 메모 (선택)" maxLength={2000} value={memo} onChange={e => setMemo(e.target.value)} />
        {selected.length > 5000 && <p role="alert">한 번에 5,000곳까지 선택할 수 있습니다.</p>}
        <button type="button" className={primary} disabled={!target || !reason.trim() || !selected.length || selected.length > 5000}
          onClick={review}>{checking ? "중복 검사 중…" : "이관 미리보기"}</button>
        {failed && <p role="alert">중복 검사를 완료하지 못했습니다. 담당자와 배정 상태를 새로고침한 뒤 다시 시도하세요.</p>}
      </fieldset>}
  </details>;
}
