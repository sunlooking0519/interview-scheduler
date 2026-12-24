"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "../../../../lib/supabase/client";
import { formatSize, proposalLimit } from "@/features/admin/proposal-size";
import { prepareUpload, finishUpload } from "./upload-actions";

export default function Upload({ children, disabled }: { children: ReactNode; disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [size, setSize] = useState(0);
  const tooLarge = size > proposalLimit;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled || tooLarge) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const file = form.get("pdf");
    const title = String(form.get("title") ?? "").trim();
    const guidance = String(form.get("guidance") ?? "").trim();
    if (!title || !(file instanceof File) || file.size > proposalLimit || !file.size) {
      setError("제목과 PDF 파일을 확인하세요.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (await file.slice(0,5).text() !== "%PDF-" || !(await file.slice(-1024).text()).includes("%%EOF")) {
        setError("정상적인 PDF 파일인지 확인하세요.");
        return;
      }
      const ticket = await prepareUpload();
      if (!ticket) throw new Error();
      const result = await createClient().storage.from("private-proposals")
        .uploadToSignedUrl(ticket.path, ticket.token, file.slice(0, file.size, "application/pdf"), { contentType: "application/pdf" });
      if (result.error) throw result.error;
      const status = await finishUpload(ticket.id, title, guidance);
      if (status === "uploaded") {
        element.reset();
        setSize(0);
        router.replace("/admin/proposals?result=uploaded");
        router.refresh();
        return;
      }
      setError(status === "invalid" ? "제목과 PDF 파일을 확인하세요." : "등록을 완료하지 못했습니다. 다시 시도해 주세요.");
    } catch {
      setError("업로드를 완료하지 못했습니다. 연결 상태와 보관함을 확인한 후 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={submit} method="post" className="rounded-2xl border border-slate-200 bg-white p-5">
    <fieldset disabled={busy || disabled} className="min-w-0 space-y-4">
      {children}
      <label className="block text-sm font-semibold">PDF 원본 · 최대 16MB
        <input className="mt-1 block w-full rounded-xl border border-slate-300 bg-white p-3 text-sm" type="file"
          name="pdf" required accept="application/pdf,.pdf" onChange={e => {
            setSize(e.target.files?.[0]?.size ?? 0);
            setError("");
          }}/>
      </label>
      {size > 0 && <p className="text-sm" aria-live="polite">선택한 파일 {formatSize(size)}</p>}
      {(tooLarge || error) && <p className="text-sm text-red-700" role="alert">
        {tooLarge ? "16MB를 초과했습니다. PDF 용량을 줄여 주세요." : error}
      </p>}
      <button disabled={tooLarge || busy} className="rounded-xl bg-indigo-700 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? "업로드 및 확인 중…" : "비공개로 등록"}
      </button>
    </fieldset>
  </form>;
}
