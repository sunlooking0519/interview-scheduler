import { convert } from "html-to-text";
import type { MessageStructureObject } from "imapflow";

export const sender = "navermail_noreply@navercorp.com";

export function noticePart(node?: MessageStructureObject): MessageStructureObject | undefined {
  if (!node || node.disposition?.toLowerCase() === "attachment" || node.type.startsWith("message/")) return;
  if (/^text\/(html|plain)$/.test(node.type)) return node;
  return node.childNodes?.map(noticePart).filter(Boolean).sort((a,b) =>
    Number(b?.type === "text/html") - Number(a?.type === "text/html"))[0];
}

export function parseBounce(subject: string, body: string, html: boolean) {
  const email = subject.match(/^\[네이버\s*메일\]\s*([^\s@]+@[^\s@]+?)(?:으로|로)\s*메일 발송이 실패/iu)?.[1]?.toLowerCase();
  if (!email) return;
  const text = (html ? convert(body, { wordwrap:false, selectors:[
    {selector:"a",options:{ignoreHref:true}}, {selector:"img",format:"skip"}
  ] }) : body).replace(/\s+/g," ");
  const date = text.match(/보낸 시간\s*:\s*(\d{4}-\d\d-\d\d)\s+(AM|PM|오전|오후)\s*(\d{1,2}):(\d\d)\s*\(GMT\s*\+09:00\)/i);
  const original = text.match(/받는 사람 주소\s*:\s*([^\s]+?)\s*메일 제목\s*:\s*(.+?)\s*실패 사유\s*:/);
  if (!date || !original || original[1].toLowerCase() !== email || +date[3]<1 || +date[3]>12) return;
  const hour = +date[3]%12 + (/pm|오후/i.test(date[2]) ? 12 : 0);
  const sent = new Date(date[1]+"T"+String(hour).padStart(2,"0")+":"+date[4]+":00+09:00");
  if (!Number.isFinite(sent.valueOf())) return;
  const invalid = /사유 원문\s*:\s*550\s+5\.1\.1\b/.test(text);
  return { p_email:email, p_subject:original[2].trim(), p_sent:sent.toISOString(), p_reason:invalid ? "invalid" : "review" };
}
