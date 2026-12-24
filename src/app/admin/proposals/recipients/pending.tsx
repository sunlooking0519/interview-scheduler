"use client";

import { useState, useTransition, type ReactNode } from "react";

const button = "rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50";

type Props = {
  entries: { revision: string; email: string; card: ReactNode }[];
  query: string;
  size: number;
  approve: (ids: string[]) => Promise<number | null>;
};

export default function Pending({ entries, query, size, approve }: Props) {
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState(0);
  const [busy, start] = useTransition();
  const [message, setMessage] = useState("");
  const current = Math.min(page, Math.max(0, Math.ceil(entries.length / size) - 1));
  const visible = entries.slice(current * size, (current + 1) * size);
  const ids = entries.map(row => row.revision).filter(id => selected.has(id));

  function submit() {
    if (!ids.length || !window.confirm(`선택한 수신 이메일 ${ids.length}건을 일괄 승인하시겠습니까?\n승인해도 메일은 발송되지 않습니다.`)) return;
    start(async () => {
      const count = await approve(ids).catch(() => null);
      if (count === null) {
        setMessage("승인 결과를 확인하지 못했습니다. 새로고침 후 승인 상태를 확인하세요.");
        return;
      }
      setSelected(new Set());
      setMessage(`${count}건 승인 완료 · 정보 변경 또는 승인 불가로 ${ids.length - count}건 제외`);
    });
  }

  return <>
    <fieldset disabled={busy} className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50 p-4">
      <legend className="sr-only">승인 대기 항목 선택</legend>
      <button className={button} disabled={!entries.length} onClick={() => setSelected(new Set(entries.map(r => r.revision)))}>
        {query ? "검색 결과" : "승인 대기"} 전체 선택 ({entries.length}건)
      </button>
      {entries.length > size && <button className={button} onClick={() => setSelected(new Set([...selected, ...visible.map(r => r.revision)]))}>현재 페이지 선택</button>}
      <button className={button} disabled={!ids.length} onClick={() => setSelected(new Set())}>선택 해제</button>
      <button className="rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" disabled={!ids.length} onClick={submit}>
        {busy ? "승인 중…" : `선택 ${ids.length}건 일괄 승인`}
      </button>
    </fieldset>
    {message && <p role="status">{message}</p>}
    <p className="text-sm text-slate-600">총 {entries.length}건 · {current+1}페이지 · 전체 선택은 모든 페이지에 적용됩니다.</p>
    {visible.map(({revision, email, card}) => <div key={revision} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
      <input type="checkbox" className="size-5 accent-indigo-700" aria-label={email+" 선택"} disabled={busy}
        checked={selected.has(revision)} onChange={e => {
          const next = new Set(selected);
          if (e.target.checked) next.add(revision);
          else next.delete(revision);
          setSelected(next);
        }}/>
      {card}
    </div>)}
    <div className="flex gap-2">
      {current > 0 && <button className={button} onClick={() => setPage(current-1)}>이전</button>}
      {(current+1)*size < entries.length && <button className={button} onClick={() => setPage(current+1)}>다음</button>}
    </div>
  </>;
}
