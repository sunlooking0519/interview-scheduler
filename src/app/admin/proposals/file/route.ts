import { requireAdmin, requireSalesStaff } from "@/server/admin-auth";
import { createServiceClient } from "../../../../../lib/supabase/service";

const bucket = "private-proposals";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const batch = params.has("batch");
  const { supabase } = batch ? await requireSalesStaff() : await requireAdmin();
  const id = params.get("id");
  const missing = () => new Response("파일을 찾을 수 없습니다.", { status: 404 });
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) return missing();
  const db = supabase.schema("scheduler");
  if (batch) {
    const { data, error } = await db.rpc("proposal_batch_options");
    if (error || !data?.files?.some((file: { id: string }) => file.id === id)) return missing();
  } else {
    const { data } = await db.from("proposal_library").select("id").eq("id", id).maybeSingle();
    if (!data) return missing();
  }
  const file = await createServiceClient().storage.from(bucket).download(id + ".pdf");
  if (!file.data) return missing();
  return new Response(file.data.stream(), { headers: {
    "Content-Type": "application/pdf",
    "Content-Disposition": (!batch && params.has("download") ? "attachment" : "inline") + '; filename="proposal.pdf"',
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": batch ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
  } });
}
