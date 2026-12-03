import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { purgeExpiredCancelledInterviews } from "@/server/cancelled-interview-retention";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const provided = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  if (!secret || secret.length < 32 || Buffer.byteLength(provided) !== Buffer.byteLength(expected)
    || !timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    return new NextResponse("Unauthorized", { status: 401 });
  }
  try {
    return NextResponse.json(await purgeExpiredCancelledInterviews());
  } catch (error) {
    console.error("Cancelled reservation cleanup job failed", error);
    return NextResponse.json({ error: "Cancelled reservation cleanup unavailable" }, { status: 503 });
  }
}
