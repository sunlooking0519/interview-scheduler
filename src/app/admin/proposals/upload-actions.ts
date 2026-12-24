"use server";

import { requireAdmin } from "@/server/admin-auth";
import { createServiceClient } from "../../../../lib/supabase/service";
import { proposalLimit } from "@/features/admin/proposal-size";

const bucket = "private-proposals";

export async function prepareUpload() {
  const { user } = await requireAdmin();
  const id = crypto.randomUUID();
  const path = `incoming/${user.id}/${id}.pdf`;
  const { data, error } = await createServiceClient().storage.from(bucket)
    .createSignedUploadUrl(path, { upsert: false });
  return error || !data ? null : { id, path, token: data.token };
}

export async function finishUpload(id: string, title: string, guidance: string) {
  const { user, supabase } = await requireAdmin();
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
      typeof title !== "string" || typeof guidance !== "string") return "invalid";
  const storage = createServiceClient().storage.from(bucket);
  const path = `incoming/${user.id}/${id}.pdf`;
  const { data: file, error } = await storage.download(path);
  if (error || !file) return "error";
  if (!title.trim() || title.length > 120 || guidance.length > 500 ||
      file.size > proposalLimit || file.type !== "application/pdf" ||
      await file.slice(0, 5).text() !== "%PDF-" || !(await file.slice(-1024).text()).includes("%%EOF")) {
    await storage.remove([path]);
    return "invalid";
  }
  const destination = id + ".pdf";
  const moved = await storage.move(path, destination);
  if (moved.error) return "error";
  const result = await supabase.schema("scheduler").from("proposal_library")
    .insert({ id, title: title.trim(), guidance: guidance.trim() });
  if (result.error) {
    await storage.remove([destination]);
    return "error";
  }
  return "uploaded";
}
