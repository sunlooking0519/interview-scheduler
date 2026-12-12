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

export async function submitProposal(email: string, title: string, pdf: Buffer) {
  if (mailConfiguration() !== "ready") return "failed";
  const transport = naverTransport();
  try {
    const result = await transport.sendMail({
      from: { name: "김경희총국", address: officialMail },
      replyTo: officialMail,
      to: { name: "", address: email },
      envelope: { from: officialMail, to: [email] },
      subject: "[김경희총국] " + title.replace(/[\r\n]+/g, " "),
      text: "안녕하세요. 김경희총국입니다.\n\n교육 프로그램 제안서를 첨부합니다. 검토 후 문의 사항은 이 메일로 회신해 주세요.\n\n감사합니다.\n김경희총국 드림",
      attachments: [{ content: pdf, filename: "제안서.pdf", contentType: "application/pdf" }],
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
