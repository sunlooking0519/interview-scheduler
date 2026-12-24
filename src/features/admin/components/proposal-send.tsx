import { proposalLimit } from "@/features/admin/proposal-size";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { defaultCard, personalize, validTemplate } from "../mail-template";
import { requireSalesStaff } from "@/server/admin-auth";
import { createServiceClient } from "../../../../lib/supabase/service";
import { mailConfiguration, officialMail, submitProposal } from "@/server/naver-smtp";
import { ProposalForm, type Options } from "./proposal-form";

const states = {
  pending: ["최고관리자 승인 대기 중", "bg-amber-100 text-amber-900"],
  approved: ["승인 완료", "bg-emerald-100 text-emerald-900"],
  rejected: ["반려 · 이메일 확인 필요", "bg-red-100 text-red-800"],
  blocked: ["승인 불가 · 이메일 확인 필요", "bg-red-100 text-red-800"],
};
type ContactStatus = { id: string; contact: string | null; email: string; state: keyof typeof states };

async function options(kind: string, org: string) {
  const { user, supabase } = await requireSalesStaff();
  const { data } = await supabase.schema("scheduler").rpc("proposal_mail_options", { p_kind: kind, p_org: org });
  return { actor: user.id, choices: data as (Options & { statuses: ContactStatus[] }) | null };
}

async function send(kind: string, org: string, request: string, previous: string, form: FormData) {
  "use server";
  return deliver(kind, org, request, form, false);
}

export async function sendBatchItem(form: FormData) {
  "use server";
  const kind = String(form.get("kind"));
  if (kind !== "school" && kind !== "sales") return "changed";
  return deliver(kind, String(form.get("org")), crypto.randomUUID(), form, true);
}

async function deliver(kind: string, org: string, request: string, form: FormData, batch: boolean) {
  const { actor, choices } = await options(kind, org);
  const recipient = choices?.recipients.find(r => r.revision === form.get("recipient"));
  const file = choices?.files.find(f => f.id === form.get("file") && f.title === form.get("title"));
  const template = choices?.templates.find(t => t.revision === form.get("template"));
  if (!choices || !template || !validTemplate(template) || !recipient || !file || form.get("confirm") !== "yes") return "changed";
  const requested = form.get("cardSlot");
  const slot = requested ?? defaultCard(template);
  if ((slot !== "card" && slot !== "card2") || (requested && !template[slot])) return "changed";
  if (mailConfiguration() !== "ready") return "failed";
  const message = personalize(template, {
    organization: choices.organization, contact: recipient.contact, title: file.title, address: officialMail,
  });
  if (batch && choices.organization !== form.get("organization")) return "changed";
  const service = createServiceClient();
  const db = service.schema("scheduler");
  const extraIds = form.getAll("extraFile");
  const titles = form.getAll("extraTitle");
  if ((!batch && extraIds.length) || extraIds.length > 3 || extraIds.length !== titles.length ||
      new Set([file.id, ...extraIds]).size !== extraIds.length + 1) return "changed";
  const attachments = [file];
  for (const [index, id] of extraIds.entries()) {
    const extra = choices.files.find(f => f.id === id && f.title === titles[index]);
    if (!extra) return "changed";
    attachments.push(extra);
  }
  const pdfs = [];
  let bytes = 0;
  for (const item of attachments) {
    const { data } = await service.storage.from("private-proposals").download(item.id + ".pdf");
    if (!data || await data.slice(0,5).text() !== "%PDF-") return "file";
    bytes += data.size;
    if (bytes > proposalLimit) return "oversize";
    pdfs.push({ title: item.title, content: Buffer.from(await data.arrayBuffer()) });
  }
  const reserve = extraIds.length ? "reserve_batch_attachments" : batch ? "reserve_batch_proposal" : "reserve_template_proposal";
  const { data: email, error } = await db.rpc(reserve, {
    ...(extraIds.length ? { p_extra_ids: extraIds, p_extra_titles: titles } : {}),
    p_template: template.revision, p_subject: message.subject, p_body: message.body,
    p_actor: actor, p_kind: kind, p_org: org, p_file: file.id, p_title: file.title,
    p_revision: recipient.revision, p_request: request,
  });
  if (error) return error.code === "23505" ? "duplicate" : "changed";
  if (!email) return "duplicate";
  const status = await submitProposal(email, message, pdfs, template[slot]);
  const saved = await db.from("proposal_dispatches").update({ status }).eq("id", request).select("id").single();
  if (!batch) revalidatePath("/admin/proposals/history");
  if (!batch) revalidatePath("/admin/" + (kind === "school" ? "schools" : "sales") + "/" + org);
  if (saved.error && status === "accepted") return "unrecorded";
  return status;
}

export async function ProposalSend({ kind, org }: { kind: "school" | "sales"; org: string }) {
  const { choices } = await options(kind, org);
  return <section className="rounded-2xl border border-indigo-200 bg-white p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-bold text-slate-900">제안서 발송</h2>
      <Link className="rounded-xl border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700"
        href={`/admin/sales/fax?kind=${kind}&org=${org}`}>팩스 준비 · 발송 이력</Link>
      <Link className="text-sm font-semibold text-indigo-700" href={`/admin/proposals/history?kind=${kind}&org=${org}`}>발송 내역 →</Link>
    </div>
    {choices && <ul aria-label="수신 이메일 승인 상태" className="my-3 divide-y divide-slate-100">
      {choices.statuses.map(row => <li key={row.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
        <span className="break-all">{row.contact || "담당자"} · {row.email}</span>
        <span className={"rounded-full px-3 py-1 text-xs font-semibold " + states[row.state][1]}>
          {states[row.state][0]}{row.state === "approved" && choices.files.length > 0 && choices.templates.length > 0 && " · 제안서 발송 가능"}
        </span>
      </li>)}
    </ul>}
    {!choices ? <p role="alert">발송 권한 또는 연결 상태를 확인하세요.</p>
      : !choices.statuses.length ? <p className="text-sm text-slate-600">담당자 이메일을 등록하면 자동으로 승인을 요청합니다.</p>
      : !choices.recipients.length ? null
      : !choices.files.length ? <p className="text-sm text-slate-600">발송용으로 지정된 제안서가 없습니다.</p>
      : !choices.templates.length ? <p className="text-sm text-slate-600">사용 중인 메일 양식이 없습니다. 최고관리자에게 문의하세요.</p>
      : <ProposalForm choices={{ templates: choices.templates, organization: choices.organization, files: choices.files, recipients: choices.recipients }} address={officialMail} send={send.bind(null, kind, org, crypto.randomUUID())} />}
  </section>;
}
