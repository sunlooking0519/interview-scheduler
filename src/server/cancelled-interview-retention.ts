import "server-only";

import { createServiceClient } from "../../lib/supabase/service";
import { removeUploadedResume } from "@/server/resumes";

const FILE_PATTERN = /^uploads\/[0-9a-f-]{36}\.(pdf|doc|docx|jpg|jpeg|png|webp)$/;

export async function purgeExpiredCancelledInterviews() {
  const service = createServiceClient();
  const db = service.schema("scheduler");
  const resumePrefix = service.storage.from("resumes").getPublicUrl("uploads/").data.publicUrl;
  const started = Date.now();
  let deleted = 0;
  let resumesRemoved = 0;
  let filesPending = 0;
  let status: "completed" | "failed" = "failed";
  try {
    for (let batch = 0; batch < 5 && Date.now() - started < 45000; batch++) {
      const { data, error } = await db.rpc("purge_expired_cancelled_interviews", { p_limit: 50 });
      if (error || !data) throw new Error(`Cancelled reservation purge unavailable: ${error?.code ?? "NO_DATA"}`);
      const rows = data as { reservation_id: string | number; resume_url: string | null }[];
      deleted += rows.length;
      const paths = rows.map((row) => {
        if (!row.resume_url?.startsWith(resumePrefix)) return null;
        const path = `uploads/${row.resume_url.slice(resumePrefix.length)}`;
        return FILE_PATTERN.test(path) ? path : null;
      }).filter((path): path is string => !!path);

      for (let index = 0; index < paths.length; index += 10) {
        const removed = await Promise.all(paths.slice(index, index + 10).map((path) => removeUploadedResume(path)));
        resumesRemoved += removed.filter(Boolean).length;
        filesPending += removed.filter((ok) => !ok).length;
      }
      if (rows.length < 50) break;
    }
    status = "completed";
    if (filesPending) console.error("Cancelled reservation resume cleanup deferred", { filesPending });
    return { deleted, resumesRemoved, filesPending };
  } finally {
    try {
      const { error } = await db.from("interview_retention_runs").insert({
        status, deleted_count: deleted, resumes_removed_count: resumesRemoved, files_pending_count: filesPending,
      });
      if (error) console.error("Cancelled reservation retention audit failed", { code: error.code });
    } catch { console.error("Cancelled reservation retention audit failed"); }
  }
}
