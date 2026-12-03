"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "../../../../lib/supabase/server";
import { isBookingDate } from "@/features/booking/dates";
import { ALL_TIMES } from "@/features/booking/time-slots";
import { scheduleCalendarSync } from "@/server/calendar-sync";
import { createServiceClient } from "../../../../lib/supabase/service";
import { readResumeTicket, removeUploadedResume, verifyUploadedResume } from "@/server/resumes";

export type CandidateIdentity = { name: string; phone: string };
export type CandidateReservation = { id: string | number; interview_date: string; interview_time: string; status: "confirmed" | "cancelled" | "hired"; owner_id?: string | null; resume_url?: string | null; resume_unavailable?: boolean };

function identity(input: CandidateIdentity) {
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  const phone = typeof input?.phone === "string" ? input.phone.trim() : "";
  return name && name.length <= 60 && /^[0-9+() -]{8,20}$/.test(phone) ? { name, phone } : null;
}

function reservationId(value: string | number) {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" ? value : "";
  return /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= BigInt("9223372036854775807") ? id : "";
}

function managedResumePath(url: string | null) {
  if (!url) return "";
  const prefix = createServiceClient().storage.from("resumes").getPublicUrl("uploads/").data.publicUrl;
  const path = url.startsWith(prefix) ? `uploads/${url.slice(prefix.length)}` : "";
  return /^uploads\/[0-9a-f-]{36}\.(pdf|doc|docx|jpg|jpeg|png|webp)$/.test(path) ? path : "";
}

export async function cancelCandidateReservation(input: CandidateIdentity, id: string | number): Promise<{ error: string }> {
  const candidate = identity(input);
  if (!candidate || !/^[1-9][0-9]{0,18}$/.test(String(id))) return { error: "예약 정보를 다시 확인해 주세요." };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.schema("scheduler").rpc("cancel_candidate_reservation", { p_name: candidate.name, p_phone: candidate.phone, p_id: String(id) });
    if (error || data !== true) return { error: "취소할 예약을 찾을 수 없거나 이미 취소되었습니다." };
    revalidatePath("/admin");
    scheduleCalendarSync();
    return { error: "" };
  } catch { return { error: "예약 취소 서비스에 연결할 수 없습니다." }; }
}

export async function findCandidateReservations(input: CandidateIdentity): Promise<{ data: CandidateReservation[]; error: string }> {
  const candidate = identity(input);
  if (!candidate) return { data: [], error: "이름과 전화번호를 다시 입력해 주세요." };
  try {
    const supabase = await createClient();
    const args = { p_name: candidate.name, p_phone: candidate.phone };
    let { data, error } = await supabase.schema("scheduler").rpc("find_candidate_reservations_with_owner", args);
    if (error?.code === "PGRST202" || error?.code === "42883") {
      const fallback = await supabase.schema("scheduler").rpc("find_candidate_reservations", args);
      data = fallback.data;
      error = fallback.error;
    }
    if (error) return { data: [], error: "예약 내역을 조회할 수 없습니다. 관리자에게 문의해 주세요." };
    const reservations = (data ?? []) as CandidateReservation[];
    if (reservations.length === 0) return { data: [], error: "" };
    try {
      const { data: resumes, error: resumeError } = await createServiceClient().schema("scheduler").from("interviews")
        .select("id,resume_url").in("id", reservations.map((row) => String(row.id)));
      if (resumeError) throw resumeError;
      const resumeById = new Map((resumes ?? []).map((row) => [String(row.id), row.resume_url]));
      return { data: reservations.map((row) => {
        const url = resumeById.get(String(row.id)) ?? null;
        return { ...row, resume_url: managedResumePath(url) ? url : null };
      }), error: "" };
    } catch {
      // Keep schedule editing available if the optional resume service is unavailable.
      return { data: reservations.map((row) => ({ ...row, resume_unavailable: true })), error: "" };
    }
  } catch {
    return { data: [], error: "예약 조회 서비스에 연결할 수 없습니다." };
  }
}

export async function updateCandidateReservation(input: CandidateIdentity, id: string | number, date: string, time: string): Promise<{ error: string }> {
  const candidate = identity(input);
  const idText = reservationId(id);
  if (!idText) {
    return { error: "예약 ID를 확인할 수 없습니다. 예약 내역을 다시 조회해 주세요." };
  }
  if (!candidate || !isBookingDate(date) || !ALL_TIMES.includes(time)) {
    return { error: "입력한 정보와 면접 일정을 확인해 주세요." };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.schema("scheduler").rpc("update_candidate_reservation", {
      p_name: candidate.name, p_phone: candidate.phone, p_id: idText, p_date: date, p_time: time,
    });
    if (error?.code === "23505") return { error: "이미 예약된 시간입니다. 다른 시간을 선택해 주세요." };
    if (error?.code === "P0001") return { error: "선택한 시간이 마감되었습니다. 다른 시간을 선택해 주세요." };
    if (error || data !== true) return { error: "수정할 예약을 찾을 수 없거나 수정할 수 없는 상태입니다." };
    revalidatePath("/admin");
    scheduleCalendarSync();
    return { error: "" };
  } catch {
    return { error: "예약 변경 서비스에 연결할 수 없습니다." };
  }
}

export async function replaceCandidateResume(input: CandidateIdentity, id: string | number, ticket: string): Promise<{ error: string; resumeUrl?: string }> {
  const candidate = identity(input);
  const idText = reservationId(id);
  if (!candidate || !idText || typeof ticket !== "string" || ticket.length > 2048) return { error: "예약 정보를 다시 확인해 주세요." };
  let newPath = "";
  let stage = "upload ticket";
  try {
    newPath = readResumeTicket(ticket, candidate.name, candidate.phone);
    stage = "uploaded file verification";
    const newUrl = await verifyUploadedResume(newPath);
    stage = "reservation lookup";
    const service = createServiceClient();
    const { data: previous, error: readError } = await service.schema("scheduler").from("interviews")
      .select("id,name,phone,status,hired_at,resume_url").eq("id", idText).maybeSingle();
    const samePhone = (phone: string) => phone.replace(/[^0-9+]/g, "") === candidate.phone.replace(/[^0-9+]/g, "");
    if (readError || !previous || previous.name !== candidate.name || !samePhone(previous.phone) || previous.status !== "confirmed" || previous.hired_at) {
      if (readError) console.error("Candidate resume reservation lookup failed", { code: readError.code, message: readError.message });
      await removeUploadedResume(newPath);
      return { error: "수정할 예약을 찾을 수 없거나 수정할 수 없는 상태입니다." };
    }
    stage = "reservation update";
    let update = service.schema("scheduler").from("interviews").update({ resume_url: newUrl })
      .eq("id", idText).eq("name", previous.name).eq("phone", previous.phone).eq("status", "confirmed").is("hired_at", null);
    update = previous.resume_url ? update.eq("resume_url", previous.resume_url) : update.is("resume_url", null);
    const { data: saved, error: saveError } = await update.select("id").maybeSingle();
    if (saveError || !saved) {
      console.error("Candidate resume reservation update failed", { code: saveError?.code, message: saveError?.message, matched: !!saved });
      await removeUploadedResume(newPath);
      const code = saveError?.code ?? "NO_ROW";
      return { error: `업로드는 되었지만 예약에 연결하지 못했습니다. 관리자에게 확인코드 ${code}를 알려주세요.` };
    }
    const oldPath = managedResumePath(previous.resume_url);
    if (oldPath) await removeUploadedResume(oldPath);
    revalidatePath("/admin");
    return { error: "", resumeUrl: newUrl };
  } catch (error) {
    console.error("Candidate resume replacement failed", { stage, message: error instanceof Error ? error.message : "unknown error" });
    if (newPath) await removeUploadedResume(newPath);
    return { error: stage === "uploaded file verification"
      ? "업로드한 파일을 확인하지 못했습니다. JPG 이미지 형식과 파일 크기를 확인해 다시 시도해 주세요."
      : "이력서 저장 요청을 완료하지 못했습니다. 다시 시도해 주세요." };
  }
}
