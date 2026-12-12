import { createHash } from "node:crypto";
import { verifyNaver } from "@/server/naver-smtp";

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== "production" || Date.now() > 1797086444000 ||
      createHash("sha256").update(request.headers.get("authorization") ?? "").digest("hex") !== "50b049a8a4f6e4ba999d86c37a3a517731ece6efc195c1cda2fc877ce1cad710")
    return new Response(null, { status: 404 });
  return Response.json({ status: await verifyNaver() }, { headers: { "Cache-Control": "no-store" } });
}
