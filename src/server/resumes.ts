import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServiceClient } from "../../lib/supabase/service";
import { MAX_RESUME_SIZE, RESUME_TYPES } from "@/features/booking/resume";

function sign(value: string) {
  const secret = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Resume storage is not configured");
  return createHmac("sha256", secret).update(`resume-upload:${value}`).digest("base64url");
}
export function resumeTicket(path: string, name: string, phone: string) {
  const payload = Buffer.from(JSON.stringify({ path, name: name.trim(), phone: phone.trim(), expires: Date.now() + 60 * 60 * 1000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
export function readResumeTicket(ticket: string, name: string, phone: string): string {
  const [payload, signature] = ticket.split(".");
  if (!payload || !signature) throw new Error("Invalid resume ticket");
  const expected = sign(payload);
  if (Buffer.byteLength(signature) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error("Invalid resume ticket");
  const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (data.name !== name.trim() || data.phone !== phone.trim() || data.expires < Date.now() || !/^uploads\/[0-9a-f-]{36}\.(pdf|doc|docx|jpg|jpeg|png|webp)$/.test(data.path)) throw new Error("Expired or invalid resume ticket");
  return data.path;
}
export function newResumePath(extension: string) { return `uploads/${randomUUID()}.${extension}`; }

export async function verifyUploadedResume(path: string) {
  const storage = createServiceClient().storage.from("resumes");
  const { data, error } = await storage.download(path);
  if (error || !data || !data.size || data.size > MAX_RESUME_SIZE) throw new Error("Resume upload missing or invalid");
  const bytes = new Uint8Array(await data.arrayBuffer());
  const extension = path.split(".").pop()!;
  const valid = extension === "pdf" ? Buffer.from(bytes.slice(0, 5)).toString() === "%PDF-"
    : extension === "doc" ? Buffer.from(bytes.slice(0, 8)).toString("hex") === "d0cf11e0a1b11ae1"
    : extension === "docx" ? bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4 && Buffer.from(bytes).includes(Buffer.from("word/"))
    : extension === "jpg" || extension === "jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : extension === "png" ? Buffer.from(bytes.slice(0, 8)).toString("hex") === "89504e470d0a1a0a"
    : extension === "webp" ? Buffer.from(bytes.slice(0, 4)).toString() === "RIFF" && Buffer.from(bytes.slice(8, 12)).toString() === "WEBP"
    : false;
  if (!valid || !RESUME_TYPES[extension]) throw new Error("Invalid resume format");
  return storage.getPublicUrl(path).data.publicUrl;
}
export async function removeUploadedResume(path: string): Promise<boolean> {
  try {
    const service = createServiceClient();
    const url = service.storage.from("resumes").getPublicUrl(path).data.publicUrl;
    const { count, error: readError } = await service.schema("scheduler").from("interviews").select("id", { count: "exact", head: true }).eq("resume_url", url);
    if (readError || count !== 0) return false;
    const { error } = await service.storage.from("resumes").remove([path]);
    if (error) { console.error("Resume cleanup failed", { path, message: error.message }); return false; }
    return true;
  }
  catch { console.error("Resume cleanup failed", { path }); return false; }
}

// Upload tickets expire after one hour. A full-day grace period protects uploads
// that are still in progress when the daily cleanup runs.
export async function pruneUnreferencedResumes(now = new Date()) {
  const service = createServiceClient();
  const references = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await service.schema("scheduler").from("interviews")
      .select("resume_url").not("resume_url", "is", null).order("id", { ascending: true }).range(offset, offset + 999);
    if (error || !data) throw new Error("Cannot read resume references");
    for (const row of data) {
      if (typeof row.resume_url !== "string") continue;
      const match = row.resume_url.match(/\/storage\/v1\/object\/public\/resumes\/(uploads\/[0-9a-f-]{36}\.(?:pdf|doc|docx|jpg|jpeg|png|webp))$/);
      if (match) references.add(match[1]);
    }
    if (data.length < 1000) break;
  }

  const storage = service.storage.from("resumes");
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  const stale: string[] = [];
  let scanned = 0;
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await storage.list("uploads", { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error || !data) throw new Error("Cannot list resume uploads");
    scanned += data.length;
    for (const item of data) {
      const path = `uploads/${item.name}`;
      if (item.id && /^uploads\/[0-9a-f-]{36}\.(pdf|doc|docx|jpg|jpeg|png|webp)$/.test(path)
        && item.created_at && Date.parse(item.created_at) < cutoff && !references.has(path)) stale.push(path);
    }
    if (data.length < 100) break;
  }
  for (let i = 0; i < stale.length; i += 100) {
    const { error } = await storage.remove(stale.slice(i, i + 100));
    if (error) throw new Error("Cannot remove stale resumes");
  }
  return { scanned, removed: stale.length };
}
