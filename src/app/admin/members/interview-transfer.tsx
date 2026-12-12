"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { previewInterviews, transferInterviews, type InterviewOption } from "./transfer-action";

type Person = { id: string; name: string };
const field = "w-full rounded-lg border border-slate-300 bg-white p-2";
const button = "rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white disabled:opacity-50";
const states = { open: "이관 가능", booked: "이미 예약됨", closed: "미개방" };

function Submit() {
  const { pending } = useFormStatus();
  return <button disabled={pending} className={button}>{pending ? "처리 중…" : "면접 이관 확정"}</button>;
}

export function InterviewTransfer({ from, targets }: { from: Person; targets: Person[] }) {
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<InterviewOption[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [memo, setMemo] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "error" | "ready" | "review">("idle");
  const available = rows.filter(i => i.state === "open");
  const selected = available.filter(i => checked.includes(i.id));
  const target = targets.find(t => t.id === to);

  async function check(id: string) {
    setTo(id);
    setRows([]);
    setChecked([]);
    if (!id) return setState("idle");
    setState("loading");
    try {
      const options = await previewInterviews(from.id, id);
      if (!options) return setState("error");
      setRows(options);
      setState("ready");
    } catch { setState("error"); }
  }

  return <details className="mt-3 rounded-xl border border-indigo-200 bg-white p-3 text-sm">
    <summary className="cursor-pointer font-bold text-indigo-800">예정 면접 이관</summary>
    {state === "review" && target ? <form action={transferInterviews} className="mt-4 space-y-3">
      <h3 className="font-bold">면접 이관 미리보기 · {selected.length}건</h3>
      <p>{from.name} → {target.name}</p>
      <p className="whitespace-pre-wrap break-words">{reason}{memo && "\n" + memo}</p>
      <input type="hidden" name="from" value={from.id} />
      <input type="hidden" name="to" value={target.id} />
      <input type="hidden" name="reason" value={reason} />
      <input type="hidden" name="memo" value={memo} />
      <ol className="max-h-64 overflow-auto rounded-lg bg-slate-50 p-3">
        {selected.map(i => <li key={i.id}><input type="hidden" name="booking" value={[i.id, i.date, i.time].join("|")} />
          {i.date} {i.time} · {i.name}</li>)}
      </ol>
      <p>시간과 이력서는 유지됩니다. 지원자에게 자동 알림을 보내지 않습니다. 기존 담당자의 열린 시간은 다시 예약될 수 있습니다.</p>
      <label className="block"><input name="confirm" type="checkbox" value="yes" required /> 담당자와 일정을 확인했습니다.</label>
      <div className="flex gap-3"><button type="button" onClick={() => setState("ready")}>선택 수정</button><Submit /></div>
    </form> : <div className="mt-3 space-y-3">
      <p>한국 시간 기준으로 시작 전인 확정 면접만 표시합니다. 채용·취소된 예약은 제외합니다.</p>
      {!targets.length ? <p>인수 가능한 강사가 없습니다.</p> : <label className="block">인계받을 강사
        <select className={field} disabled={state === "loading"} value={to} onChange={e => check(e.target.value)}>
          <option value="">강사 선택</option>
          {targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>}
      {state === "loading" && <p role="status">예약 가능 시간 확인 중…</p>}
      {state === "error" && <p role="alert">예약을 확인할 수 없습니다. 담당자와 면접 이관 설정을 확인하세요.</p>}
      {target && state !== "loading" && <button type="button" className="text-indigo-700" onClick={() => check(to)}>시간표 다시 확인</button>}
      {state === "ready" && <>
        <p>예정 {rows.length}건 · 가능 {available.length}건 · 선택 {selected.length}건</p>
        {available.length > 0 && <button type="button" className="font-bold text-indigo-700"
          onClick={() => setChecked(selected.length === available.length ? [] : available.map(i => i.id))}>
          {selected.length === available.length ? "선택 해제" : "가능한 면접 전체 선택"}
        </button>}
        <div className="max-h-64 divide-y overflow-auto">
          {rows.map(i => <label key={i.id} className="block py-2">
            <input type="checkbox" disabled={i.state !== "open"} checked={checked.includes(i.id)}
              onChange={e => setChecked(e.target.checked ? [...checked, i.id] : checked.filter(id => id !== i.id))} />
            {" "}{i.date} {i.time} · {i.name} · {states[i.state]}
          </label>)}
        </div>
        {rows.some(i => i.state === "closed") && <p>미개방 시간은 인수자가 면접 관리에서 열어야 합니다.</p>}
        {selected.length > 1000 && <p role="alert">한 번에 최대 1,000건까지 선택할 수 있습니다.</p>}
        {available.length > 0 && <>
          <input className={field} aria-label="면접 이관 사유" placeholder="이관 사유 (필수)" value={reason} maxLength={100} onChange={e => setReason(e.target.value)} />
          <textarea className={field} aria-label="면접 인수인계 메모" placeholder="인수인계 메모 (선택)" value={memo} maxLength={2000} onChange={e => setMemo(e.target.value)} />
          <button type="button" className={button} disabled={!selected.length || selected.length > 1000 || !reason.trim()} onClick={() => setState("review")}>이관 미리보기</button>
        </>}
      </>}
    </div>}
  </details>;
}
