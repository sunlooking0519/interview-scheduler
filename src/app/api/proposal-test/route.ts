import { createHash } from "node:crypto";
import { createServiceClient } from "../../../../lib/supabase/service";
import { mailConfiguration, officialMail, submitProposal } from "@/server/naver-smtp";
import { personalize } from "@/features/admin/mail-template";

export async function POST(request: Request) {
  const token = request.headers.get("authorization") ?? "";
  if (process.env.VERCEL_ENV !== "production" || !/^Bearer [a-f0-9]{64}$/.test(token))
    return new Response(null, {status:404});
  const digest = createHash("sha256").update(token).digest("hex");
  const client = createServiceClient();
  const tests = client.schema("scheduler").from("single_mail_check_c72f");
  const {data:row,error} = await tests.select("*").eq("digest",digest).eq("state","ready").maybeSingle();
  if (error || !row || Date.parse(row.expires_at) <= Date.now()) return new Response(null,{status:404});
  if (mailConfiguration() !== "ready") return Response.json({status:"configuration"});
  const {data} = await client.storage.from("private-proposals").download(row.file_id+".pdf");
  if (!data || data.size !== 674285 || (await data.slice(0,5).text()) !== "%PDF-") return Response.json({status:"file"});
  const pdf = Buffer.from(await data.arrayBuffer());
  const message = personalize(row, {organization:"테스트 기관",contact:"담당자",title:row.title,address:officialMail});
  message.subject="[테스트] "+message.subject;
  const {data:claim} = await tests.update({state:"sending"}).eq("digest",digest).eq("state","ready")
    .gt("expires_at",new Date().toISOString()).select("email").single();
  if (!claim) return Response.json({status:"not_claimed"});
  const status = await submitProposal(claim.email,message,pdf);
  await tests.update({state:status}).eq("digest",digest);
  return Response.json({status,subject:message.subject,bytes:pdf.length});
}
