"use client";

import { MailCard, CardPicker } from "@/features/admin/components/mail-card";
import { CardInput } from "./card-input";
import { useState } from "react";
import { useFormStatus } from "react-dom";
import { defaultCard, type MailTemplate, variables, personalize, validTemplate } from "@/features/admin/mail-template";

type Item = MailTemplate & { enabled: boolean };
const empty: Item = { name: "", subject: "", body: "", enabled: false, revision: "" };
const input = "mt-2 block w-full rounded-xl border border-slate-300 bg-white p-3 font-normal";
const button = "rounded-xl bg-indigo-700 px-4 py-3 font-semibold text-white disabled:opacity-50";

function Save({ valid }: { valid: boolean }) {
  const { pending } = useFormStatus();
  return <button disabled={!valid || pending} className={button}>{pending ? "저장 중…" : "양식 저장"}</button>;
}

export function Editor({ templates, save, address }: {
  templates: Item[]; save: (form: FormData) => Promise<void>; address: string;
}) {
  const [busy, setBusy] = useState(false);
  const [item, set] = useState(templates[0] ?? empty);
  const preview = personalize(item, { organization: "서울행복초등학교", contact: "김담당", title: "AI미래 직업 캠프", address });
  const slot = defaultCard(item);
  const valid = validTemplate(item);
  return <div className="grid items-start gap-5 text-sm lg:grid-cols-[17rem_minmax(0,1fr)]">
    <aside className="grid gap-2">
      <button disabled={busy} className={button} onClick={() => set(empty)}>＋ 새 양식</button>
      {!templates.some(t => t.enabled) && <p className="p-2 text-amber-800">사용 중인 양식이 없어 발송할 수 없습니다.</p>}
      {templates.map(t => <button disabled={busy} key={t.revision} onClick={() => set(t)} aria-pressed={item.revision === t.revision}
        className="rounded-xl border border-slate-200 bg-white p-4 text-left aria-pressed:border-indigo-600 aria-pressed:bg-indigo-50">
        <span className={t.enabled ? "text-emerald-800" : "text-slate-500"}>{t.enabled ? "사용 중" : "사용 중지"}</span>
        <strong className="mt-1 block break-all">{t.name}</strong>
      </button>)}
    </aside>
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <form action={save} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 font-semibold">
        <input type="hidden" name="revision" value={item.revision}/>
        <label className="block">양식 이름<input className={input} name="name" required maxLength={80} value={item.name} onChange={e=>set({...item,name:e.target.value})}/></label>
        <label className="block">메일 제목<input className={input} name="subject" required maxLength={180} value={item.subject} onChange={e=>set({...item,subject:e.target.value})}/></label>
        <label className="block">메일 본문<textarea className={input} rows={12} name="body" required maxLength={8000} value={item.body} onChange={e=>set({...item,body:e.target.value})}/></label>
        <p className="font-normal text-slate-600">제목과 본문에서 아래 항목을 중괄호와 함께 입력하세요. 담당자명이 없으면 ‘담당자’로 표시됩니다.</p>
        <div className="flex flex-wrap gap-2">{variables.map(v=><code className="rounded bg-indigo-50 p-1 text-indigo-800" key={v}>{"{"+v+"}"}</code>)}</div>
        {item.name && item.subject && item.body && !valid && <p role="alert" className="text-red-700">빈칸이나 지원하지 않는 자동 입력 항목을 확인하세요.</p>}
        <label className="block"><input type="checkbox" name="enabled" checked={item.enabled} onChange={e=>set({...item,enabled:e.target.checked})}/> 발송 양식으로 사용</label>
        {(["card","card2"] as const).map(key =>
          <CardInput key={item.revision+key} slot={key} card={item[key]} busy={busy} setBusy={setBusy}
            change={card => set(current => ({ ...current, [key]: card }))}/>)}
        <CardPicker label="기본 명함" template={item} slot={slot}
          change={value => set({ ...item, prefer_second: value === "card2" })}/>
        <Save valid={valid && !busy}/>
      </form>
      <section className="min-w-0 space-y-4 rounded-2xl border border-indigo-200 bg-white p-5">
        <h2 className="font-bold text-indigo-700">미리보기 · 예시 수신자</h2>
        <p className="break-words text-lg font-bold">{preview.subject || "메일 제목"}</p>
        <p className="whitespace-pre-wrap break-words border-t border-slate-200 pt-4 leading-6">{preview.body || "본문을 입력하면 여기에 표시됩니다."}</p>
        <MailCard card={item[slot]}/>
      </section>
    </div>
  </div>;
}
