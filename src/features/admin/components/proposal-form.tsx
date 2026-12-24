"use client";

import { MailCard, CardPicker } from "@/features/admin/components/mail-card";
import { useActionState, useState } from "react";

import { defaultCard, type CardSlot, senderName, personalize, type MailTemplate } from "../mail-template";

export type Options = {
  templates: MailTemplate[];
  organization: string;
  recipients: { revision: string; contact: string | null; email: string }[];
  files: { id: string; title: string; guidance: string; bytes?: number | null }[];
};
const messages: Record<string, string> = {
  accepted: "네이버 메일 서버에 발송이 접수됐습니다.",
  unrecorded: "발송이 접수됐지만 결과 저장에 실패했습니다. 다시 보내지 마세요.",
  failed: "발송하지 못했습니다. 관리자에게 메일 설정 확인을 요청하세요.",
  unknown: "발송 결과를 확인할 수 없습니다. 재발송 전에 관리자에게 확인하세요.",
  file: "첨부할 PDF를 읽을 수 없습니다. 관리자에게 문의하세요.",
  duplicate: "이미 처리된 요청이거나 10분 내 같은 주소로 발송을 시도한 제안서입니다.",
  changed: "담당자 승인, 배정, 양식 또는 제안서 상태를 확인하고 새로고침하세요.",
};
const field = "mt-1 w-full rounded-xl border border-slate-300 bg-white p-3 text-sm";

export function ProposalForm({ choices, address, send }: {
  choices: Options; address: string; send: (previous: string, form: FormData) => Promise<string>;
}) {
  const [status, action, pending] = useActionState(send, "");
  const [revision, setRevision] = useState("");
  const [id, setId] = useState("");
  const [version, setVersion] = useState(choices.templates.length === 1 ? choices.templates[0].revision : "");
  const [selectedCard, setCard] = useState<CardSlot | null>(null);
  const template = choices.templates.find(t => t.revision === version);
  const slot = selectedCard ?? (template ? defaultCard(template) : "card");
  const file = choices.files.find(f => f.id === id);
  const person = choices.recipients.find(r => r.revision === revision);
  const message = file && person && template && personalize(template, {
    organization: choices.organization, contact: person.contact, title: file.title, address,
  });
  if (status) return <p role="status" className="mt-2 font-semibold">{messages[status]}</p>;
  return <form action={action} className="mt-3 space-y-4 text-sm">
    <div className="grid gap-3 md:grid-cols-3">
      <label className="min-w-0">승인된 수신자
        <select className={field} name="recipient" required value={revision} onChange={e => setRevision(e.target.value)}>
          <option value="">담당자 선택</option>
          {choices.recipients.map(r => <option key={r.revision} value={r.revision}>{r.contact || "담당자"} · {r.email}</option>)}
        </select>
      </label>
      <label className="min-w-0">첨부할 제안서
        <select className={field} name="file" required value={id} onChange={e => setId(e.target.value)}>
          <option value="">제안서 선택</option>
          {choices.files.map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
        </select>
      </label>
      <label className="min-w-0">메일 양식
        <select className={field} name="template" required value={version} onChange={e=>{ setVersion(e.target.value); setCard(null); }}>
          <option value="">양식 선택</option>
          {choices.templates.map(t => <option key={t.revision} value={t.revision}>{t.name}</option>)}
        </select>
      </label>
    </div>
    {template && <CardPicker template={template} slot={slot} change={setCard}/>}
    {file?.guidance && <p className="break-words text-slate-600">내부 안내 · {file.guidance}</p>}
    {message && file && person && <div key={id+revision+version+slot} className="space-y-3 rounded-xl bg-indigo-50 p-4">
      <input type="hidden" name="title" value={file.title}/>
      <p>발신 및 회신 · {senderName} ({address})</p>
      <p className="break-all font-bold">받는 사람 · {person.email}</p>
      <p className="break-words">제목 · {message.subject}</p>
      <p className="whitespace-pre-wrap break-words rounded-xl bg-white p-4 leading-6">{message.body}</p>
      <MailCard card={template?.[slot]}/>
      <p>선택한 PDF는 서버에서 자동 첨부됩니다. 같은 주소에 같은 파일은 10분 내 다시 보낼 수 없습니다.</p>
      <label className="block"><input required type="checkbox" name="confirm" value="yes"/> 수신자, 메일 내용과 제안서를 확인했습니다.</label>
      <button disabled={pending} className="rounded-xl bg-indigo-700 px-5 py-3 font-semibold text-white disabled:opacity-50">{pending ? "발송 중…" : "제안서 메일 발송"}</button>
    </div>}
  </form>;
}
