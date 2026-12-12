import { requireAdmin } from "@/server/admin-auth";
import { createServiceClient } from "../../../../../lib/supabase/service";
import { NextResponse } from "next/server";

const bucket = "private-proposals";
const limit = 4 * 1024 * 1024;

export async function POST(request: Request) {
  const { supabase } = await requireAdmin();
  const url = new URL(request.url);
  if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  const finish = (result: string) =>
    NextResponse.redirect(new URL("/admin/proposals?result=" + result, url), 303);
  if (Number(request.headers.get("content-length")) > limit + 65536) return finish("invalid");
  const form = await request.formData();
  const file = form.get("pdf");
  const title = String(form.get("title") ?? "").trim();
  const guidance = String(form.get("guidance") ?? "").trim();
  if (!(file instanceof File) || file.size > limit || file.type !== "application/pdf" ||
    !title || title.length > 120 || guidance.length > 500 ||
    await file.slice(0, 5).text() !== "%PDF-" || !(await file.slice(-1024).text()).includes("%%EOF"))
    return finish("invalid");

  const id = crypto.randomUUID();
  const path = id + ".pdf";
  const storage = createServiceClient().storage.from(bucket);
  const { error } = await storage.upload(path, file, { contentType: "application/pdf", upsert: false });
  if (error) return finish("error");
  const result = await supabase.schema("scheduler").from("proposal_library").insert({ id, title, guidance });
  if (result.error) {
    await storage.remove([path]);
    return finish("error");
  }
  return finish("uploaded");
}

export async function GET(request: Request) {
  const { supabase } = await requireAdmin();
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const missing = () => new Response("파일을 찾을 수 없습니다.", { status: 404 });
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) return missing();
  const { data } = await supabase.schema("scheduler").from("proposal_library").select("id").eq("id", id).maybeSingle();
  if (!data) return missing();
  const file = await createServiceClient().storage.from(bucket).download(data.id + ".pdf");
  if (!file.data) return missing();
  return new Response(file.data, { headers: {
    "Content-Type": "application/pdf",
    "Content-Disposition": (params.has("download") ? "attachment" : "inline") + '; filename="proposal.pdf"',
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "frame-ancestors 'none'",
  } });
}
