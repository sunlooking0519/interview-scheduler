"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { schoolProvinces } from "@/features/admin/school-filters";
import { schoolCheckRegions } from "@/features/admin/school-check-regions";
import { SchoolImportDialog } from "./school-import-dialog";

type School = { name: string; level: string; address: string; phone: string; sourceUrl: string };
type Preview = {
  official: number; existing: number; matched: number; checkedAt: string;
  candidates: (School & { id: string })[];
  review: (School & { reason: string })[];
  unverified: { name: string; level: string }[];
};

export function SchoolUpdateActions({ province, district }: { province: string; district: string }) {
  const [recent, setRecent] = useState<[string, string][]>([]);
  return <div className="flex flex-wrap items-center gap-2">
    <SchoolCheckDialog province={province} district={district} recent={recent} />
    <SchoolImportDialog onApplied={setRecent} />
  </div>;
}

function SchoolCheckDialog({ province, district, recent }: { province: string; district: string; recent: [string, string][] }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const [selectedProvince, setProvince] = useState("");
  const [region, setRegion] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [pending, setPending] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const regions = schoolCheckRegions.filter(item => item.province === selectedProvince)
    .sort((a, b) => a.district.localeCompare(b.district, "ko"));
  const recentRegions = schoolCheckRegions.filter(item => recent.some(([area, district]) =>
    item.province === area && item.district === district));
  const control = "mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2";
  const button = "rounded-xl bg-indigo-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50";

  function resetResults() {
    setPreview(null);
    setIds([]);
    setError("");
    setMessage("");
  }

  function open() {
    resetResults();
    const preferred = recentRegions.length === 1 ? recentRegions[0] :
      schoolCheckRegions.find(item => item.province === province && item.district === district);
    setProvince(preferred?.province ?? province);
    setRegion(preferred?.code ?? "");
    dialog.current?.showModal();
  }

  async function submit(mode: "preview" | "apply") {
    if (!region || pending) return;
    setPending(mode);
    if (mode === "preview") resetResults();
    else setError("");
    try {
      const response = await fetch("/admin/schools/check", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, region, ...(mode === "apply" ? { ids } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) { setPreview(null); setIds([]); }
        setError(data.error ?? "학교 확인을 처리하지 못했습니다.");
        return;
      }
      if (mode === "preview") setPreview(data as Preview);
      else {
        setPreview(null);
        setIds([]);
        setMessage(`${data.added}개교 등록 · ${data.skipped}개교 이미 등록됨`);
        router.refresh();
      }
    } catch {
      setError("학교 확인 결과를 불러오지 못했습니다. 연결 상태를 확인해 주세요.");
    } finally {
      setPending(null);
    }
  }

  return <>
    <button type="button" onClick={open} className="rounded-xl border border-indigo-300 bg-white px-4 py-2.5 text-sm font-bold text-indigo-700 hover:bg-indigo-50">학교확인</button>
    <dialog ref={dialog} aria-labelledby="school-check-title" onCancel={event => { if (pending) event.preventDefault(); }}
      className="m-auto max-h-[90dvh] w-[min(94vw,760px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 shadow-2xl backdrop:bg-slate-950/60">
      <div className="flex items-start justify-between gap-4 border-b p-5">
        <div><h2 id="school-check-title" className="text-xl font-bold">학교확인</h2>
          <p className="mt-1 text-sm text-slate-600">학교알리미의 운영 중인 초·중·고와 분교를 등록 목록과 비교합니다.</p></div>
        <button type="button" onClick={() => dialog.current?.close()} disabled={!!pending} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">닫기</button>
      </div>
      <div className="space-y-4 p-5" aria-busy={!!pending}>
        {recentRegions.length > 1 && <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">최근 업로드 지역</span>
          {recentRegions.map(item => <button key={item.code} type="button" disabled={!!pending}
            className="rounded-lg border px-2 py-1 text-indigo-700 disabled:opacity-50"
            onClick={() => { setProvince(item.province); setRegion(item.code); resetResults(); }}>{item.district}</button>)}
        </div>}
        <form onSubmit={event => { event.preventDefault(); void submit("preview"); }} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <label className="text-sm font-semibold">광역지역
            <select className={control} disabled={!!pending} value={selectedProvince}
              onChange={event => { setProvince(event.target.value); setRegion(""); resetResults(); }}>
              <option value="">선택</option>
              {schoolProvinces.map(value => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold">시·군·구
            <select className={control} disabled={!selectedProvince || !!pending} value={region}
              onChange={event => { setRegion(event.target.value); resetResults(); }}>
              <option value="">선택</option>
              {regions.map(item => <option key={item.code} value={item.code}>{item.district}</option>)}
            </select>
          </label>
          <button className={button + " self-end"} disabled={!region || !!pending}>{pending === "preview" ? "대조 중…" : "공식 목록 대조"}</button>
        </form>
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        {message && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{message}</p>}
        {preview && <section className="space-y-4" aria-label="학교 대조 결과">
          <div className="rounded-xl bg-slate-50 p-3 text-sm">
            <p>학교알리미 {preview.official}개교 · DB {preview.existing}개교 · 일치 {preview.matched}개교</p>
            <p className="mt-1 text-slate-600">{new Date(preview.checkedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} (KST)</p>
          </div>
          <h3 className="font-bold">등록 가능한 누락 학교 {preview.candidates.length}곳</h3>
          {preview.candidates.length > 0 && <>
            <ul className="max-h-64 divide-y overflow-auto rounded-xl border">
              {preview.candidates.map(school => <li key={school.id} className="flex items-start justify-between gap-3 p-3">
                <label className="flex min-w-0 gap-3 text-sm">
                  <input type="checkbox" className="mt-1 self-start" disabled={!!pending} checked={ids.includes(school.id)}
                    onChange={event => setIds(current => event.target.checked ? [...current, school.id] : current.filter(id => id !== school.id))} />
                  <span><strong>{school.name}</strong> · {school.level}<span className="block text-slate-600">{school.address} · {school.phone}</span></span>
                </label>
                <a className="shrink-0 text-sm text-indigo-700 underline" href={school.sourceUrl} target="_blank" rel="noreferrer">출처</a>
              </li>)}
            </ul>
            <button type="button" className={button} disabled={!ids.length || !!pending} onClick={() => void submit("apply")}>
              {pending === "apply" ? "등록 중…" : `선택한 ${ids.length}개교 등록`}
            </button>
          </>}
          {preview.review.length > 0 && <details className="rounded-xl border p-3 text-sm">
            <summary className="cursor-pointer font-bold">검토 필요 {preview.review.length}곳</summary>
            <ul className="mt-2 space-y-2">{preview.review.map((school, index) => <li key={index}>
              <a className="text-indigo-700 underline" href={school.sourceUrl} target="_blank" rel="noreferrer">{school.name}</a> · {school.level} · {school.reason}
            </li>)}</ul>
          </details>}
          {preview.unverified.length > 0 && <details className="rounded-xl border p-3 text-sm">
            <summary className="cursor-pointer font-bold">공식 목록에서 이름 미확인 {preview.unverified.length}곳</summary>
            <ul className="mt-2 space-y-1">{preview.unverified.map((school, index) => <li key={index}>{school.name} · {school.level}</li>)}</ul>
          </details>}
        </section>}
      </div>
    </dialog>
  </>;
}
