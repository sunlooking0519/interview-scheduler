import { senderName } from "@/features/admin/mail-template";
import "server-only";
import { createTransport } from "nodemailer";

export const officialMail = "raccoon08@naver.com";
export function mailConfiguration() {
  const user = process.env.NAVER_MAIL_USER?.trim().toLowerCase();
  if (!user || !process.env.NAVER_MAIL_PASSWORD?.trim()) return "missing";
  if (user !== officialMail && user !== officialMail.split("@")[0]) return "mismatch";
  return "ready";
}

function naverTransport() {
  return createTransport({
    host: "smtp.naver.com", port: 465, secure: true,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user: officialMail.split("@")[0], pass: process.env.NAVER_MAIL_PASSWORD!.trim() },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    logger: false, debug: false,
  });
}

export async function verifyNaver() {
  const status = mailConfiguration();
  if (status !== "ready") return status;
  const transport = naverTransport();
  try {
    await transport.verify();
    return "verified";
  } catch (error) {
    return (error as { code?: string })?.code === "EAUTH" ? "rejected" : "unreachable";
  } finally {
    transport.close();
  }
}

export async function submitProposal(email: string, message: { subject: string; body: string }, pdfs: { title: string; content: Buffer }[], card?: string | null) {
  if (mailConfiguration() !== "ready") return "failed";
  const transport = naverTransport();
  try {
    const cid = crypto.randomUUID() + "@proposal.local";
    const html = card ? message.body.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;").replace(/\r\n?|\n/g, "<br>") +
      `<br><br><img src="cid:${cid}" alt="발신자 명함" width="480" style="max-width:100%;height:auto">` : undefined;
    const result = await transport.sendMail({
      from: { name: senderName, address: officialMail },
      replyTo: officialMail,
      to: { name: "", address: email },
      envelope: { from: officialMail, to: [email] },
      subject: message.subject.replace(/[\r\n]+/g, " "),
      text: message.body,
      html,
      attachments: [...pdfs.map(({ title, content }, index) => ({
        content, contentType: "application/pdf",
        filename: pdfs.length === 1 ? "제안서.pdf" :
          `${index + 1}_${title.replace(/[\\/:*?"<>|\r\n]/g, "_").replace(/\.pdf$/i, "")}.pdf`,
      })), ...(card ? [{
        filename: "명함.jpg", contentType: "image/jpeg", content: Buffer.from(card, "base64"),
        cid, contentDisposition: "inline" as const,
      }] : [])],
      disableFileAccess: true, disableUrlAccess: true,
    });
    return result.accepted.length === 1 ? "accepted" : "failed";
  } catch (error) {
    const e = error as { code?: string; responseCode?: number };
    return e?.code === "EAUTH" || Number(e?.responseCode) >= 400 ? "failed" : "unknown";
  } finally {
    transport.close();
  }
}
