import { requireSalesStaff } from "@/server/admin-auth";
import { createServiceClient } from "../../../../lib/supabase/service";
import { mailConfiguration, officialMail, submitProposal } from "@/server/naver-smtp";
import { ProposalForm, type Options } from "./proposal-form";

async function options(kind: string, org: string) {
  const { user, supabase } = await requireSalesStaff();
  const { data } = await supabase.schema("scheduler").rpc("proposal_options", { p_kind: kind, p_org: org });
  return { actor: user.id, choices: data as Options | null };
}

async function send(kind: string, org: string, request: string, previous: string, form: FormData) {
  "use server";
  const { actor, choices } = await options(kind, org);
  const recipient = choices?.recipients.find(r => r.revision === form.get("recipient"));
  const file = choices?.files.find(f => f.id === form.get("file") && f.title === form.get("title"));
  if (!recipient || !file || form.get("confirm") !== "yes") return "changed";
  if (mailConfiguration() !== "ready") return "failed";
  const service = createServiceClient();
  const db = service.schema("scheduler");
  const { data } = await service.storage.from("private-proposals").download(file.id + ".pdf");
  if (!data || data.size > 4194304 || await data.slice(0,5).text() !== "%PDF-") return "file";
  const pdf = Buffer.from(await data.arrayBuffer());
  const { data: email, error } = await db.rpc("reserve_proposal", {
    p_actor: actor, p_kind: kind, p_org: org, p_file: file.id, p_title: file.title,
    p_revision: recipient.revision, p_request: request,
  });
  if (error) return error.code === "23505" ? "duplicate" : "changed";
  if (!email) return "duplicate";
  const status = await submitProposal(email, file.title, pdf);
  const saved = await db.from("proposal_dispatches").update({ status }).eq("id", request).select("id").single();
  if (saved.error && status === "accepted") return "unrecorded";
  return status;
}

export async function ProposalSend({ kind, org }: { kind: "school" | "sales"; org: string }) {
  const { choices } = await options(kind, org);
  return <section className="rounded-2xl border border-indigo-200 bg-white p-5">
    <h2 className="text-lg font-bold text-slate-900">제안서 발송</h2>
    {!choices ? <p role="alert">발송 권한 또는 연결 상태를 확인하세요.</p>
      : !choices.recipients.length ? <p className="text-sm text-slate-600">최고관리자가 승인한 담당자 이메일이 필요합니다.</p>
      : !choices.files.length ? <p className="text-sm text-slate-600">발송용으로 지정된 제안서가 없습니다.</p>
      : <ProposalForm choices={choices} address={officialMail} send={send.bind(null, kind, org, crypto.randomUUID())} />}
  </section>;
}
