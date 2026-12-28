import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { collectBounces } from "@/server/bounce-sync";

export const maxDuration = 60;
async function run(request: NextRequest, secret: string | undefined) {
  const provided = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || secret.length < 32 || Buffer.byteLength(provided) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) return new NextResponse("Unauthorized", { status: 401 });
  try { const result = await collectBounces(); return NextResponse.json(result, {status: result.ok ? 200 : 503}); }
  catch { return NextResponse.json({ error: "Bounce collection unavailable" }, { status: 503 }); }
}
export async function GET(request: NextRequest) { return run(request, process.env.CRON_SECRET); }
