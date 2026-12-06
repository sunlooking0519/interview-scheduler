"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Preview = { total: number; changed: number; unchanged: number; issueCount: number; legacy: boolean;
  issues: { row: number; message: string }[];
  changes: { row: number; organization: string; fields: string[] }[]; fingerprint: string };

export function SalesImportDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [skipAcknowledged, setSkipAcknowledged] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const submit = async (mode: "preview" | "apply") => {
    if (!file || pending) return;
    if (mode === "preview") setSkipAcknowledged(false);
    setPending(true); setError("");
    try {
      const form = new FormData();
      form.set("file", file); form.set("mode", mode);
      if (mode === "apply" && preview) form.set("fingerprint", preview.fingerprint);
      if (mode === "apply" && preview?.legacy && acknowledged) form.set("acknowledgeLegacy", "yes");
      if (mode === "apply" && preview?.issueCount && skipAcknowledged) form.set("skipIssues", "yes");
      const response = await fetch("/admin/sales/import", { method: "POST", credentials: "same-origin", body: form });
      const data = await response.json() as Preview & { error?: string; applied?: boolean; skipped?: number };
      if (!response.ok) throw new Error(data.error ?? "엑셀을 처리하지 못했습니다.");
      if (mode === "preview") setPreview(data);
      else {
        setMessage(`${data.changed}개 기관의 변경 사항을 반영했습니다. 변경 없음 ${data.unchanged}개 · 제외 ${data.skipped ?? 0}개`);
        setPreview(null); setFile(null);
        if (fileInput.current) fileInput.current.value = "";
        dialog.current?.close(); router.refresh();
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "엑셀을 처리하지 못했습니다."); }
    finally { setPending(false); }
  };
  return <>
    <button type="button" onClick={() => { setError(""); dialog.current?.showModal(); }} className="rounded-xl border border-indigo-300 bg-white px-4 py-2.5 text-sm font-semibold text-indigo-700">엑셀 업로드</button>
    {message && <p role="status" className="mt-2 text-sm font-semibold text-emerald-700">{message}</p>}
    <dialog ref={dialog} aria-label="영업 엑셀 업로드" className="m-auto max-h-[90dvh] w-[min(94vw,720px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 shadow-2xl backdrop:bg-slate-950/60">
      <div className="flex items-start justify-between gap-3 border-b p-5"><div><h2 className="text-xl font-bold">영업 엑셀 업로드</h2><p className="mt-1 text-sm text-slate-600">사이트에서 내려받은 ‘기관 목록’ 파일 또는 기존 ‘김경희’ 시트를 업로드하세요.</p></div><button type="button" disabled={pending} onClick={() => dialog.current?.close()} className="rounded-lg border px-3 py-2">닫기</button></div>
      <div className="space-y-4 p-5">
        <p className="rounded-xl bg-indigo-50 p-4 text-sm leading-6 text-indigo-950">선택하지 않은 컬럼과 비운 셀은 그대로 유지합니다. 특이사항은 기존 글 아래에 추가한 내용만 새 활동으로 기록합니다. 담당자가 여러 명이면 기존 줄 순서를 유지하고 새 담당자는 이름을 새 줄에 추가해 주세요. 기관 삭제와 담당자 삭제는 웹에서 진행해 주세요.</p>
        <label className="block text-sm font-semibold">엑셀 파일 (.xlsx, 최대 5MB)<input ref={fileInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); setAcknowledged(false); setSkipAcknowledged(false); setError(""); }} className="mt-2 block w-full rounded-xl border p-3 text-sm" /></label>
        <button type="button" disabled={!file || pending} onClick={() => submit("preview")} className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{pending ? "비교 중…" : "변경 내용 미리보기"}</button>
        {preview && <section className="rounded-xl border p-4"><h3 className="font-bold">업로드 미리보기</h3><p className="mt-2 text-sm">파일 {preview.total}행 · 변경 {preview.changed}곳 · 변경 없음 {preview.unchanged}곳 · 확인 필요 {preview.issueCount}곳</p>
          {preview.legacy && <div className="mt-3 rounded-lg bg-amber-50 p-3 text-sm leading-6 text-amber-950">기존 파일에는 기관 ID와 다운로드 당시 값이 없습니다. 기관명을 내 기관 목록과 정확히 대조하고, 현재 DB값과 다른 내용을 변경 후보로 보여줍니다. 오래된 파일이라면 최신 값을 덮어쓸 수 있으니 아래 후보를 모두 확인해 주세요. ‘최근 업데이트’ 열은 가져오지 않습니다.</div>}
          {preview.changes.length > 0 && <div className="mt-3 max-h-48 overflow-y-auto rounded-lg bg-slate-50 p-3 text-sm"><p className="font-semibold">반영할 항목</p><ul className="mt-2 space-y-1">{preview.changes.map((item) => <li key={item.row}>{item.row}행 · {item.organization}: {item.fields.join(", ")}</li>)}</ul></div>}
          {preview.issueCount > 0 && <div className="mt-3 max-h-48 overflow-y-auto rounded-lg bg-rose-50 p-3 text-sm text-rose-800"><p className="font-semibold">확인 필요 · 이번 반영에서 제외할 행</p><ul className="mt-2 space-y-1">{preview.issues.map((issue, index) => <li key={index}>{issue.row}행: {issue.message}</li>)}</ul></div>}
          {preview.legacy && <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} className="mt-1" /><span>기관명 매칭과 변경 후보를 확인했으며, 현재 DB값을 기준으로 반영하는 데 동의합니다.</span></label>}
          {preview.issueCount > 0 && <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={skipAcknowledged} onChange={(event) => setSkipAcknowledged(event.target.checked)} className="mt-1" /><span>확인 필요 {preview.issueCount}행은 저장하지 않고, 변경 가능 {preview.changed}곳만 반영합니다. 제외한 행은 엑셀을 수정한 뒤 다시 업로드하겠습니다.</span></label>}
          <button type="button" disabled={pending || preview.changed === 0 || preview.legacy && !acknowledged || preview.issueCount > 0 && !skipAcknowledged} onClick={() => submit("apply")} className="mt-4 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">{pending ? "반영 중…" : `${preview.changed}곳 변경 반영`}</button>
        </section>}
        {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      </div>
    </dialog>
  </>;
}
