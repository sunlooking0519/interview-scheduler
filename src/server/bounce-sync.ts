import "server-only";
import { ImapFlow } from "imapflow";
import { createServiceClient } from "../../lib/supabase/service";
import { mailConfiguration, officialMail } from "./naver-smtp";
import { noticePart, parseBounce, sender } from "./bounce-parser";

async function readNotice(client: ImapFlow, uid: number) {
  const msg = await client.fetchOne(String(uid), { envelope:true, bodyStructure:true, headers:["Authentication-Results"] }, {uid:true});
  if (!msg || msg.envelope?.from?.length !== 1 || msg.envelope.from[0].address?.toLowerCase() !== sender) return;
  if (/\b(?:dmarc|dkim|spf)=fail\b/i.test(msg.headers?.toString() ?? "")) return;
  const part = noticePart(msg.bodyStructure);
  if (!part || (part.size ?? 0)>256*1024) return;
  const { content } = await client.download(String(uid), part.part || "1", {uid:true, maxBytes:256*1024});
  if (!content) return;
  const chunks: Buffer[] = [];
  for await (const chunk of content) chunks.push(Buffer.from(chunk));
  return parseBounce(msg.envelope.subject ?? "", Buffer.concat(chunks).toString("utf8"), part.type==="text/html");
}

export async function lastCollection() {
  const { data } = await createServiceClient().schema("scheduler").from("bounce_sync").select("*").eq("id",1).single();
  return data;
}

export async function collectBounces() {
  const db = createServiceClient().schema("scheduler");
  const previous = await lastCollection();
  if (!previous) throw new Error("Sync state unavailable");
  const state = { validity:previous.validity, last_uid:previous.last_uid, matched:0, unmatched:0, result:"connection" };
  const client = new ImapFlow({
    host:"imap.naver.com", port:993, secure:true, tls:{minVersion:"TLSv1.2",rejectUnauthorized:true},
    auth:{user:officialMail.split("@")[0],pass:process.env.NAVER_MAIL_PASSWORD?.trim() ?? ""},
    logger:false, disableAutoIdle:true, connectionTimeout:8000, greetingTimeout:8000, socketTimeout:10000
  });
  client.on("error", () => client.close());
  const deadline = Date.now()+35000;
  try {
    if (mailConfiguration()!=="ready") throw new Error("Configuration");
    await client.connect();
    const box = await client.mailboxOpen("INBOX",{readOnly:true});
    if (state.validity !== String(box.uidValidity)) {
      state.validity = String(box.uidValidity);
      state.last_uid = 0;
    }
    const ids = await client.search({from:sender, ...(state.last_uid ? {uid:(state.last_uid+1)+":*"} :
      {since:new Date(Date.now()-30*86400000)})}, {uid:true});
    if (!ids) throw new Error("Search failed");
    for (const uid of ids.sort((a,b)=>a-b)) {
      if (uid <= state.last_uid) continue;
      if (Date.now()>deadline) break;
      const args = await readNotice(client,uid);
      if (args) {
        const {data,error} = await db.rpc("collect_bounce",args);
        if (error) { state.result="database"; throw new Error("Record failed"); }
        if (data==="matched") state.matched++;
        if (data==="unmatched") state.unmatched++;
      } else state.unmatched++;
      state.last_uid=uid;
    }
    state.result=ids.some(uid=>uid>state.last_uid) ? "more" : "done";
  } catch {
    // Preserve progress up to the last committed notice. Never log mailbox content.
  } finally {
    client.close();
  }
  let update = db.from("bounce_sync").update({...state,checked_at:new Date().toISOString()}).eq("id",1);
  update = previous.checked_at ? update.eq("checked_at",previous.checked_at) : update.is("checked_at",null);
  const {error} = await update;
  if (error) throw new Error("Sync state unavailable");
  return {ok:["done","more"].includes(state.result),matched:state.matched,unmatched:state.unmatched};
}
