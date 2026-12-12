import "server-only";
import { createTransport } from "nodemailer";

export const officialMail = "raccoon08@naver.com";
export function mailConfiguration() {
  const user = process.env.NAVER_MAIL_USER?.trim().toLowerCase();
  if (!user || !process.env.NAVER_MAIL_PASSWORD?.trim()) return "missing";
  if (user !== officialMail && user !== officialMail.split("@")[0]) return "mismatch";
  return "ready";
}

export async function verifyNaver() {
  const status = mailConfiguration();
  if (status !== "ready") return status;
  const transport = createTransport({
    host: "smtp.naver.com", port: 465, secure: true,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user: officialMail.split("@")[0], pass: process.env.NAVER_MAIL_PASSWORD!.trim() },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    logger: false, debug: false,
  });
  try {
    await transport.verify();
    return "verified";
  } catch (error) {
    return (error as { code?: string })?.code === "EAUTH" ? "rejected" : "unreachable";
  } finally {
    transport.close();
  }
}
