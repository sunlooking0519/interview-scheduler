"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { findCandidateReservations, replaceCandidateResume, updateCandidateReservation, type CandidateIdentity, type CandidateReservation } from "@/app/(candidate)/application/actions";
import { prepareResumeUpload } from "@/app/(candidate)/booking/resume-actions";
import { RESUME_TYPES, resumeError } from "@/features/booking/resume";
import { createClient } from "../../../../lib/supabase/client";
import { BookingCalendar } from "@/features/booking/components/booking-calendar";
import { AvailableTimeButtons } from "@/features/booking/components/available-time-buttons";
import { formatInterviewDate } from "@/lib/date";
import { CancelReservationButton } from "@/features/booking/components/cancel-reservation-button";

export function ApplicationReview() {
  const router = useRouter();
  const [candidate, setCandidate] = useState<CandidateIdentity | null>(null);
  const [reservations, setReservations] = useState<CandidateReservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resumeFiles, setResumeFiles] = useState<Record<string, File | null>>({});
  const [resumeSavingId, setResumeSavingId] = useState<string | null>(null);
  const [resumeFeedback, setResumeFeedback] = useState<Record<string, { type: "progress" | "success" | "error"; text: string }>>({});
  const busy = useRef(false);
  const [originals, setOriginals] = useState<Record<string, { date: string; time: string }>>({});
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const submittedDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (submitted && !submittedDialog.current?.open) submittedDialog.current?.showModal();
  }, [submitted]);

  function finishSubmission() {
    sessionStorage.removeItem("candidate");
    router.replace("/login");
  }

  useEffect(() => {
    let active = true;
    async function load() {
      let saved: CandidateIdentity;
      try {
        saved = JSON.parse(sessionStorage.getItem("candidate") ?? "null");
        if (typeof saved?.name !== "string" || !saved.name.trim() || typeof saved.phone !== "string" || !saved.phone.trim()) throw new Error();
      } catch {
        router.replace("/login");
        return;
      }
      const result = await findCandidateReservations(saved);
      if (!active) return;
      setCandidate(saved);
      setOriginals(Object.fromEntries(result.data.map((row) => [String(row.id), { date: row.interview_date, time: row.interview_time }])));
      setReservations(result.data);
      setError(result.error);
      setLoading(false);
    }
    void load();
    return () => { active = false; };
  }, [router]);

  async function save(row: CandidateReservation) {
    if (!candidate || busy.current) return;
    const rowId = String(row.id);
    const file = resumeFiles[rowId];
    const original = originals[rowId];
    const scheduleChanged = !original || original.date !== row.interview_date || original.time !== row.interview_time;
    busy.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      if (scheduleChanged) {
        const result = await updateCandidateReservation(candidate, row.id, row.interview_date, row.interview_time);
        if (result.error) { setError(result.error); return; }
        setOriginals((values) => ({ ...values, [rowId]: { date: row.interview_date, time: row.interview_time } }));
        setMessage("면접 일정이 수정되었습니다.");
      }
      if (file) {
        const uploaded = await replaceResume(row, file);
        if (!uploaded) return;
        setMessage(scheduleChanged ? "면접 일정과 이력서가 저장되었습니다." : "이력서가 저장되었습니다.");
      }
      setSubmitted(true);
    } catch {
      setError("요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function replaceResume(row: CandidateReservation, file: File): Promise<boolean> {
    const rowId = String(row.id);
    if (!candidate) return false;
    const validation = resumeError(file.name, file.size);
    if (validation) {
      setResumeFeedback((feedback) => ({ ...feedback, [rowId]: { type: "error", text: validation } }));
      return false;
    }
    setResumeSavingId(rowId);
    const showResumeFeedback = (type: "progress" | "success" | "error", text: string) =>
      setResumeFeedback((feedback) => ({ ...feedback, [rowId]: { type, text } }));
    showResumeFeedback("progress", "이력서 업로드를 준비하고 있습니다.");
    try {
      const prepared = await prepareResumeUpload({ ...candidate, fileName: file.name, size: file.size });
      if (prepared.error || !prepared.path || !prepared.token || !prepared.ticket) {
        showResumeFeedback("error", prepared.error || "이력서 업로드를 준비하지 못했습니다.");
        return false;
      }
      showResumeFeedback("progress", "파일을 업로드하고 있습니다.");
      const extension = file.name.split(".").pop()!.toLowerCase();
      const { error: uploadError } = await createClient().storage.from("resumes")
        .uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: RESUME_TYPES[extension] });
      if (uploadError) {
        showResumeFeedback("error", /mime|not allowed|unsupported/i.test(uploadError.message)
          ? "이 이미지 형식은 현재 이력서 저장소에서 허용되지 않습니다. 관리자에게 문의해 주세요."
          : "파일 업로드에 실패했습니다. 파일 형식과 용량을 확인하고 다시 시도해 주세요.");
        return false;
      }
      showResumeFeedback("progress", "업로드한 파일을 확인하고 예약에 저장하고 있습니다.");
      const result = await replaceCandidateResume(candidate, row.id, prepared.ticket);
      if (result.error) { showResumeFeedback("error", result.error); return false; }
      setReservations((rows) => rows.map((value) => value.id === row.id ? { ...value, resume_url: result.resumeUrl ?? null, resume_unavailable: false } : value));
      setResumeFiles((files) => ({ ...files, [rowId]: null }));
      const input = document.getElementById(`resume-${row.id}`) as HTMLInputElement | null;
      if (input) input.value = "";
      showResumeFeedback("success", `${row.resume_url ? "교체" : "등록"} 완료: ${file.name}`);
      return true;
    } catch {
      showResumeFeedback("error", "이력서 저장 요청이 중단되었습니다. 다시 시도해 주세요.");
      return false;
    } finally {
      setResumeSavingId(null);
    }
  }

  function change(id: string | number, field: "interview_date" | "interview_time", value: string) {
    setReservations((rows) => rows.map((row) => row.id === id ? { ...row, [field]: value } : row));
    setMessage("");
  }

  return <div className="mt-6 space-y-5">
    {candidate && <p className="text-sm font-medium">{candidate.name} · {candidate.phone}</p>}
    {loading && <p role="status">예약 내역을 불러오는 중...</p>}
    {error && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">{error}</p>}
    {message && <p role="status" className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-700">{message}</p>}
    {!loading && !error && reservations.length === 0 && <div className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
      <p>입력한 이름과 전화번호가 모두 일치하는 예약을 찾지 못했습니다.</p>
      <p>예약할 때 입력한 이름을 정확히 확인해 주세요. 전화번호가 같아도 이름이 다르면 조회되지 않습니다.</p>
      <Link href="/login" className="inline-block font-semibold text-indigo-600 hover:underline">이름·전화번호 다시 입력하기</Link>
    </div>}
    {reservations.map((row) => <form key={row.id} className="space-y-4 rounded-2xl border border-slate-200 p-5" onSubmit={(event) => { event.preventDefault(); void save(row); }}>
      <p className="font-semibold">면접 예약 · {row.status === "confirmed" ? "확정" : row.status === "hired" ? "채용" : "취소"}</p>
      <fieldset disabled={saving || row.status !== "confirmed"} className="space-y-6">
        <legend className="mb-3 text-sm font-semibold">면접 날짜</legend>
        <BookingCalendar selected={row.interview_date} ownerId={row.owner_id ?? undefined} disabled={saving || row.status !== "confirmed"} onSelect={(value) => change(row.id, "interview_date", value)} />
        <div>
          <div aria-live="polite" aria-atomic="true" className="mb-5 rounded-xl border border-indigo-200 bg-indigo-50 p-4 sm:p-5">
            <p className="text-sm font-semibold text-indigo-700">선택한 일정</p>
            <p className="mt-2 text-lg font-bold leading-7 text-slate-900 sm:text-xl">{formatInterviewDate(row.interview_date)}</p>
            <p className="mt-1 text-2xl font-bold tracking-tight text-indigo-700 sm:text-3xl">{row.interview_time}<span className="ml-2 text-sm font-medium tracking-normal text-indigo-600">한국 표준시(KST)</span></p>
          </div>
          <h3 className="text-sm font-semibold">면접 시간 · 30분</h3>
          <AvailableTimeButtons key={`${row.id}-${originals[String(row.id)]?.date}-${originals[String(row.id)]?.time}`} date={row.interview_date} ownerId={row.owner_id ?? undefined} selected={row.interview_time} originalDate={row.status === "confirmed" ? originals[String(row.id)]?.date : undefined} originalTime={originals[String(row.id)]?.time} disabled={saving || row.status !== "confirmed"} onSelect={(time) => change(row.id, "interview_time", time)} />
        </div>
      </fieldset>
      <div className="rounded-xl border border-slate-200 p-4">
        <p className="text-sm font-semibold">이력서</p>
        {row.resume_url ? <a href={row.resume_url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm font-semibold text-indigo-600 underline">현재 이력서 보기</a>
          : <p className="mt-2 text-sm text-slate-500">{row.resume_unavailable ? "현재 이력서 정보를 확인할 수 없습니다." : "등록된 이력서가 없습니다."}</p>}
        {row.status === "confirmed" && <div className="mt-4">
          <label htmlFor={`resume-${row.id}`} className="block text-sm font-medium">새 이력서 선택</label>
          <input id={`resume-${row.id}`} type="file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" disabled={saving || resumeSavingId !== null} className="mt-2 block w-full min-w-0 text-sm file:mr-2 file:min-h-11 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:text-indigo-700" onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            const validation = file ? resumeError(file.name, file.size) : "";
            setResumeFeedback((feedback) => ({ ...feedback, [String(row.id)]: validation ? { type: "error", text: validation } : { type: "progress", text: file ? `선택한 파일: ${file.name}` : "" } }));
            setResumeFiles((files) => ({ ...files, [String(row.id)]: validation ? null : file }));
            if (validation) event.target.value = "";
          }} />
          <p className="mt-2 text-xs text-slate-500">PDF, Word(.doc, .docx), 이미지(JPG, PNG, WebP) · 최대 5MB. 파일을 선택했다면 아래 지원서 제출을 눌러 저장하세요.</p>
          {resumeFeedback[String(row.id)]?.text && <p role={resumeFeedback[String(row.id)].type === "error" ? "alert" : "status"} aria-live="polite" className={`mt-3 rounded-xl p-3 text-sm ${resumeFeedback[String(row.id)].type === "error" ? "bg-red-50 text-red-700" : resumeFeedback[String(row.id)].type === "success" ? "bg-emerald-50 text-emerald-700" : "bg-indigo-50 text-indigo-700"}`}>{resumeFeedback[String(row.id)].text}</p>}
        </div>}
      </div>
      {row.status === "confirmed" && <button type="submit" disabled={saving || resumeSavingId !== null} className="rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white disabled:bg-slate-300">{saving ? "제출 중..." : "지원서 제출"}</button>}
      {row.status === "confirmed" && candidate && <CancelReservationButton id={row.id} candidate={candidate} disabled={saving || resumeSavingId !== null} onCancelled={() => { setReservations((rows) => rows.map((value) => value.id === row.id ? { ...value, status: "cancelled" } : value)); setMessage("예약이 취소되었습니다."); }} />}
    </form>)}
    {submitted && <dialog ref={submittedDialog} onClose={finishSubmission} aria-labelledby="submission-complete-title" className="m-auto w-[min(92vw,420px)] rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl backdrop:bg-slate-950/60">
      <h2 id="submission-complete-title" className="text-lg font-bold text-slate-900">지원서 제출 완료</h2>
      <p className="mt-4 text-sm text-slate-700">지원서 제출이 완료되었습니다. 감사합니다.</p>
      <button type="button" autoFocus onClick={() => submittedDialog.current?.close()} className="mt-6 w-full rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white">확인</button>
    </dialog>}
    <Link href="/login" className="inline-block text-sm font-semibold text-indigo-600 hover:underline">지원하기로 돌아가기</Link>
  </div>;
}
