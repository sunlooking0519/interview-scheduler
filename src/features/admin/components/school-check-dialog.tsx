"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { schoolLevels, schoolProvinces } from "@/features/admin/school-filters";
import { schoolCheckRegions } from "@/features/admin/school-check-regions";
import { SchoolImportDialog } from "./school-import-dialog";

type School = { name: string; level: string; address: string; phone: string; sourceUrl: string };
const labels = { name: "학교명", level: "학교급", province: "광역지역", district: "지역", phone: "대표전화" };
const simplify = (value: string) => value.toLowerCase().replace(/\s+/g, "");
type Preview = {
  official: number; existing: number; matched: number; checkedAt: string;
  candidates: (School & { id: string })[];
  review: (School & { id: string; reason: string; canReplace: boolean; officialCode?: string; existingCodes: string[];
    changes: { field: keyof typeof labels; before: string | null; after: string | null }[] })[];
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
  const [regionQuery, setRegionQuery] = useState("");
  const [schoolQuery, setSchoolQuery] = useState("");
  const [level, setLevel] = useState("");
  const [branchesOnly, setBranchesOnly] = useState(false);
  const [held, setHeld] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [pending, setPending] = useState<"preview" | "apply" | "replace" | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const regions = schoolCheckRegions.filter(item => item.province === selectedProvince)
    .sort((a, b) => a.district.localeCompare(b.district, "ko"));
  const query = simplify(regionQuery);
  const regionMatches = query ? schoolCheckRegions.filter(item =>
    simplify(item.province + item.district).includes(query)) : [];
  const matchesResult = (school: { name: string; level: string }) =>
    simplify(school.name).includes(simplify(schoolQuery)) && (!level || school.level === level) &&
    (!branchesOnly || school.name.includes("분교"));
  const visibleCandidates = preview?.candidates.filter(matchesResult) ?? [];
  const visibleReview = preview?.review.filter(matchesResult) ?? [];
  const recentRegions = schoolCheckRegions.filter(item => recent.some(([area, district]) =>
    item.province === area && item.district === district));
  const control = "mt-1 block w-full rounded-xl border border-slate-300 bg-white px-3 py-2";
  const button = "rounded-xl bg-indigo-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50";

  function resetResults() {
    setPreview(null);
    setIds([]);
    setHeld([]);
    setSchoolQuery("");
    setLevel("");
    setBranchesOnly(false);
    setError("");
    setMessage("");
  }

  function open() {
    resetResults();
    setRegionQuery("");
    const preferred = recentRegions.length === 1 ? recentRegions[0] :
      schoolCheckRegions.find(item => item.province === province && item.district === district);
    setProvince(preferred?.province ?? province);
    setRegion(preferred?.code ?? "");
    dialog.current?.showModal();
  }

  async function submit(mode: "preview" | "apply" | "replace", id?: string) {
    if (!region || pending) return;
    setPending(mode);
    if (mode === "preview") resetResults();
    else setError("");
    try {
      const response = await fetch("/admin/schools/check", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, region, ...(mode === "apply" ? { ids } : {}), ...(mode === "replace" ? { id } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) { setPreview(null); setIds([]); }
        setError(data.error ?? "학교 확인을 처리하지 못했습니다.");
        return;
      }
      if (mode === "preview") setPreview(data as Preview);
      else if (mode === "replace") {
        setPreview(current => current && { ...current, review: current.review.filter(school => school.id !== id),
          matched: current.matched + 1, existing: data.existing });
        setMessage("선택한 학교의 기본정보를 공식 값으로 교체했습니다.");
        router.refresh();
      }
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
        <label className="block text-sm font-semibold">지역 검색
          <input className={control} value={regionQuery} disabled={!!pending} placeholder="예: 통영, 덕진"
            onChange={event => setRegionQuery(event.target.value)} />
        </label>
        {query && <div className="max-h-32 overflow-auto rounded-lg border p-2 text-sm">
          {!regionMatches.length && <p className="p-1 text-slate-600">일치하는 지원 지역이 없습니다.</p>}
          {regionMatches.map(item => <button key={item.code} type="button" disabled={!!pending}
            className="block w-full rounded p-2 text-left text-indigo-700 hover:bg-indigo-50"
            onClick={() => { setProvince(item.province); setRegion(item.code); setRegionQuery(""); resetResults(); }}>
            {item.province} {item.district}
          </button>)}
        </div>}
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
          <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <label className="text-sm font-semibold">학교명 검색
              <input className={control} value={schoolQuery} onChange={event => setSchoolQuery(event.target.value)} />
            </label>
            <label className="text-sm font-semibold">학교급
              <select className={control} value={level} onChange={event => setLevel(event.target.value)}>
                <option value="">전체</option>
                {schoolLevels.map(value => <option key={value}>{value}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={branchesOnly}
              onChange={event => setBranchesOnly(event.target.checked)} />분교만 표시</label>
          </div>
          <h3 className="font-bold">등록 가능한 누락 학교 {preview.candidates.length}곳</h3>
          {!preview.candidates.length && <p className="text-sm text-slate-600">이 지역에서 바로 등록할 학교가 없습니다.</p>}
          {preview.candidates.length > 0 && <>
            {!visibleCandidates.length && <p className="text-sm text-slate-600">현재 필터와 일치하는 누락 학교가 없습니다.</p>}
            {visibleCandidates.length > 0 &&
            <ul className="max-h-64 divide-y overflow-auto rounded-xl border">
              {visibleCandidates.map(school => <li key={school.id} className="flex items-start justify-between gap-3 p-3">
                <label className="flex min-w-0 gap-3 text-sm">
                  <input type="checkbox" className="mt-1 self-start" disabled={!!pending} checked={ids.includes(school.id)}
                    onChange={event => setIds(current => event.target.checked ? [...current, school.id] : current.filter(id => id !== school.id))} />
                  <span><strong>{school.name}</strong> · {school.level}<span className="block text-slate-600">{school.address} · {school.phone}</span></span>
                </label>
                <a className="shrink-0 text-sm text-indigo-700 underline" href={school.sourceUrl} target="_blank" rel="noreferrer">출처</a>
              </li>)}
            </ul>}
            {ids.some(id => !visibleCandidates.some(school => school.id === id)) &&
              <p className="text-sm text-slate-600">현재 필터로 숨겨진 학교도 선택 상태에 포함됩니다.</p>}
            <button type="button" className={button} disabled={!ids.length || !!pending} onClick={() => void submit("apply")}>
              {pending === "apply" ? "등록 중…" : `선택한 ${ids.length}개교 등록`}
            </button>
          </>}
          {preview.review.length > 0 && <details className="rounded-xl border p-3 text-sm">
            <summary className="cursor-pointer font-bold">검토 필요 {preview.review.length}곳</summary>
            {!visibleReview.length && <p className="mt-2 text-slate-600">현재 필터와 일치하는 검토 항목이 없습니다.</p>}
            <ul className="mt-2 divide-y">{visibleReview.map(school => <li key={school.id} className="space-y-2 py-3">
              <p><a className="font-semibold text-indigo-700 underline" href={school.sourceUrl} target="_blank" rel="noreferrer">{school.name}</a> · {school.level}</p>
              <p className="text-slate-600">{school.reason}</p>
              {school.changes.length > 0 && <table className="w-full table-fixed text-left">
                <thead className="bg-slate-50"><tr><th className="w-24 p-2">항목</th><th className="p-2">현재 DB</th><th className="p-2">공식 값</th></tr></thead>
                <tbody>{school.changes.map(change => <tr key={change.field} className="border-t">
                  <th scope="row" className="p-2">{labels[change.field]}</th><td className="break-words p-2">{change.before || "값 없음"}</td>
                  <td className="break-words p-2">{change.after || "값 없음"}</td>
                </tr>)}</tbody>
              </table>}
              {(school.existingCodes.length > 0 || school.officialCode) && <p className="break-words text-slate-600">
                DB 학교코드 {school.existingCodes.join(", ") || "미확인"} · 나이스 {school.officialCode || "미확인"}
              </p>}
              {school.address && <p className="break-words text-slate-600">공식 주소 {school.address}</p>}
              {!school.canReplace && <p className="text-slate-600">공식 코드나 값의 확인이 필요해 여기서 교체할 수 없습니다.</p>}
              <div className="flex flex-wrap items-center gap-2">
                {school.canReplace && <button type="button" className={button} disabled={!!pending || held.includes(school.id)}
                  onClick={() => void submit("replace", school.id)}>공식 값으로 교체</button>}
                <button type="button" disabled={!!pending} className="rounded-lg border px-3 py-2"
                  onClick={() => setHeld(current => current.includes(school.id) ? current.filter(id => id !== school.id) : [...current, school.id])}>
                  {held.includes(school.id) ? "보류 취소" : "이번 검토에서 보류"}
                </button>
                {held.includes(school.id) && <span role="status" className="text-slate-600">보류됨</span>}
              </div>
            </li>)}</ul>
          </details>}
          {preview.unverified.length > 0 && <details className="rounded-xl border p-3 text-sm">
            <summary className="cursor-pointer font-bold">공식 목록에서 이름 미확인 {preview.unverified.length}곳</summary>
            <ul className="mt-2 space-y-1">{preview.unverified.filter(matchesResult).map((school, index) => <li key={index}>{school.name} · {school.level}</li>)}</ul>
          </details>}
        </section>}
      </div>
    </dialog>
  </>;
}
