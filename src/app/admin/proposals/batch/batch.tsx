"use client";

import { MailCard, CardPicker } from "@/features/admin/components/mail-card";
import { useRef, useState } from "react";
import { proposalLimit, formatSize } from "@/features/admin/proposal-size";
import { schoolLevels } from "@/features/admin/school-filters";
import { defaultCard, type CardSlot, personalize, senderName } from "@/features/admin/mail-template";
import type { Options } from "@/features/admin/components/proposal-form";
import { planBatch, type Recipient } from "@/features/admin/proposal-batch";

const label: Record<string,string> = {
  approved: "승인", pending: "승인 대기", rejected: "반려", blocked: "승인 불가",
  previous: "기존 발송 또는 확인 중", duplicate: "중복", accepted: "네이버 접수",
  changed: "정보 변경 · 재확인", failed: "발송 실패", file: "PDF 오류", oversize: "첨부 합계 16MB 초과",
  unknown: "결과 불명 · 재발송 금지", unrecorded: "접수 후 저장 실패 · 재발송 금지",
};
const button = "rounded-xl bg-indigo-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-40";
const field = "min-w-0 rounded-lg border border-slate-300 bg-white p-3 text-sm";
type Props = {
  options: Pick<Options,"files" | "templates"> & { rows: Recipient[] };
  address: string;
  sendAction: (form: FormData) => Promise<string>;
};

export default function Batch({options: {files, templates, rows}, address, sendAction}: Props) {
  const [fileId, chooseFile] = useState(files[0]?.id);
  const [revision, chooseTemplate] = useState(templates[0]?.revision);
  const [draftId, setDraftId] = useState("");
  const [extraIds, setExtraIds] = useState<string[]>([]);
  const [previewId, setPreviewId] = useState("");
  const [kind, filter] = useState("");
  const [level, setLevel] = useState("");
  const [query, search] = useState("");
  const [ids, select] = useState(new Set<string>());
  const [step, change] = useState<"select"|"review"|"running"|"done">("select");
  const [results, record] = useState<Record<string,string>>({});
  const stop = useRef(false);
  const busy = useRef(false);
  const file = files.find(f => f.id === fileId);
  const [selectedCard, setCard] = useState<CardSlot | null>(null);
  const template = templates.find(t => t.revision === revision);
  const slot = selectedCard ?? (template ? defaultCard(template) : "card");
  if (!file || !template) return <p>최고관리자가 발송용 제안서와 메일 양식을 먼저 지정해야 합니다.</p>;

  const extras = files.filter(f => extraIds.includes(f.id));
  const attachments = [file, ...extras];
  const totalBytes = attachments.reduce((sum, item) => sum + (item.bytes ?? 0), 0);
  const tooLarge = totalBytes > proposalLimit;
  const preview = attachments.find(f => f.id === previewId);
  const previewUrl = (id: string) => "/admin/proposals/file?batch&id=" + encodeURIComponent(id);
  const editing = step === "select";
  const shown = rows.filter(r => (!kind || r.kind === kind) &&
    (!level || (schoolLevels.find(value => value === r.level) ?? "기타") === level) &&
    [r.organization,r.contact,r.email].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const plan = planBatch(rows.filter(r => ids.has(r.revision)), fileId);
  const targets = plan.filter(p => !p.reason);
  const recipient = targets.find(({row}) => row.revision === draftId)?.row ?? targets[0]?.row;
  const draft = personalize(template, {
    organization: recipient?.organization ?? "{기관명}",
    contact: recipient ? recipient.contact : "{담당자명}",
    title: file.title,
    address,
  });
  const available = (r: Recipient) => r.state === "approved" && !r.previous.includes(fileId);
  const visible = editing ? shown.map(row => ({row,reason: available(row) ? null :
    row.state === "approved" ? "previous" : row.state})) : plan;
  const outcomes = Object.values(results);
  const accepted = outcomes.filter(s => s === "accepted" || s === "unrecorded").length;

  async function run() {
    if (busy.current || step !== "review" || tooLarge || !file) return;
    busy.current = true;
    change("running");
    for (const {row} of targets) {
      if (stop.current) break;
      const form = new FormData();
      for (const [key,value] of Object.entries({kind: row.kind, org: row.org, organization: row.organization,
        recipient: row.revision, file: file.id, title: file.title, template: revision, confirm: "yes"})) form.set(key,value);
      if (template?.[slot]) form.set("cardSlot", slot);
      for (const extra of extras) {
        form.append("extraFile", extra.id);
        form.append("extraTitle", extra.title);
      }
      let status: string;
      try { status = await sendAction(form); }
      catch { status = "unknown"; }
      record(old => ({...old,[row.revision]: status}));
      if (status !== "accepted" && status !== "duplicate") break;
      await new Promise(resolve => setTimeout(resolve,1000));
    }
    change("done");
  }

  return <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
    <div className="grid gap-4 md:grid-cols-2">
      <label className="grid min-w-0 gap-2 font-bold">기본 제안서
        <select className={field} disabled={!editing} value={fileId} onChange={e => {
          const id = e.target.value;
          chooseFile(id);
          setExtraIds(extraIds.filter(extra => extra !== id));
          if (previewId === fileId) setPreviewId(id);
          select(new Set());
        }}>
          {files.map(f => <option key={f.id} value={f.id}>{f.title}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-2 font-bold">메일 양식
        <select className={field} disabled={!editing} value={revision} onChange={e => { chooseTemplate(e.target.value); setCard(null); }}>
          {templates.map(t => <option key={t.revision} value={t.revision}>{t.name}</option>)}
        </select>
      </label>
    </div>
    {editing && <fieldset className="space-y-2 rounded-xl border border-slate-200 p-4">
      <legend className="px-1 font-bold">추가 제안서 선택</legend>
      <p className="text-sm text-slate-600">소개서 등 최대 3개를 함께 보낼 수 있습니다. 메일의 제안서명과 중복 발송 확인은 기본 제안서를 기준으로 합니다.</p>
      {files.length === 1 && <p className="text-sm">제안서 보관함에서 추가 PDF를 발송용으로 등록해 주세요.</p>}
      <div className="grid max-h-48 gap-2 overflow-auto sm:grid-cols-2">
        {files.filter(f => f.id !== fileId).map(f => <label key={f.id} className="flex items-center gap-2 break-all text-sm">
          <input type="checkbox" className="size-4 shrink-0 accent-indigo-700" checked={extraIds.includes(f.id)}
            disabled={extraIds.length >= 3 && !extraIds.includes(f.id)}
            onChange={e => {
              setExtraIds(e.target.checked ? [...extraIds, f.id] : extraIds.filter(id => id !== f.id));
              if (previewId === f.id) setPreviewId("");
            }}/>
          {f.title}
        </label>)}
      </div>
    </fieldset>}
    <section className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm">
      <h2 className="font-bold">첨부 PDF {attachments.length}개 · 한 통에 함께 발송</h2>
      <p>첨부 합계 {attachments.every(item => item.bytes != null) ? formatSize(totalBytes) : "확인 필요"} / 최대 16MB</p>
      {tooLarge && <p role="alert" className="font-semibold text-red-700">첨부 합계가 16MB를 초과했습니다. 추가 제안서를 해제하거나 용량을 줄여 주세요.</p>}
      {attachments.map((item, i) => <div key={item.id}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 basis-48 break-words">{i ? "추가" : "기본"} · {item.title}</span>
          <button type="button" className="font-semibold text-indigo-700" aria-expanded={item.id === previewId}
            aria-label={item.title + " 미리보기"} onClick={() => setPreviewId(item.id === previewId ? "" : item.id)}>
            {item.id === previewId ? "미리보기 닫기" : "미리보기"}
          </button>
          <a href={previewUrl(item.id)} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">새 탭에서 열기 ↗</a>
        </div>
        {item.guidance && <p className="break-words text-slate-600">{item.guidance}</p>}
      </div>)}
      {preview && <iframe key={preview.id} src={previewUrl(preview.id)} title={preview.title + " 제안서 미리보기"}
        className="h-[65vh] w-full rounded-xl border border-slate-200"/>}
    </section>
    <section aria-label="메일 초안" className="space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-4">
      <h2 className="font-bold text-indigo-800">메일 초안</h2>
      <CardPicker template={template} slot={slot} change={setCard} disabled={!editing}/>
      <p className="break-all text-sm">발신 {senderName} · 발신 및 회신 {address} · 한 명씩 따로 발송합니다.</p>
      {recipient ? <label className="grid gap-1 text-sm font-medium">미리볼 수신자 (발송 대상은 변경되지 않습니다)
        <select className={field+" w-full"} value={recipient.revision} onChange={e => setDraftId(e.target.value)}>
          {targets.map(({row}) => <option key={row.revision} value={row.revision}>
            {row.organization} · {row.contact || "담당자"} · {row.email}
          </option>)}
        </select>
      </label> : <p className="text-sm text-slate-600">아래에서 수신자를 선택하면 기관명과 담당자명이 반영됩니다.</p>}
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <h3 className="break-words font-semibold"><span className="mr-3 text-sm text-slate-500">제목</span>{draft.subject}</h3>
        <p className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-slate-200 pt-3 text-sm leading-6">{draft.body}</p>
        <MailCard card={template[slot]}/>
      </div>
    </section>
    {editing && <>
      <p className="text-sm text-slate-600">이메일이 등록된 담당자만 표시합니다. 동일 기본 제안서 발송 이력이 있는 주소는 제외하며, 중복 주소는 검토 단계에서 목록의 첫 항목만 남깁니다.</p>
      <div className="flex flex-wrap items-center gap-3">
        <select aria-label="기관 구분" className={field} value={kind} onChange={e => { filter(e.target.value); setLevel(""); }}>
          <option value="">전체</option><option value="school">학교</option><option value="sales">영업기관</option>
        </select>
        {kind === "school" && <select aria-label="학교급" className={field} value={level} onChange={e => setLevel(e.target.value)}>
          <option value="">학교급 전체</option>
          {schoolLevels.map(value => <option key={value}>{value}</option>)}
          <option>기타</option>
        </select>}
        <input className={field+" flex-1"} type="search" placeholder="기관명, 담당자, 이메일" aria-label="수신자 검색" value={query} onChange={e => search(e.target.value)}/>
        <button className={field} onClick={() => select(new Set([...ids,...shown.filter(available).map(r => r.revision)]))}>검색 결과 중 발송 가능 전체 선택</button>
        <button className={field} onClick={() => select(new Set())}>전체 해제</button>
      </div>
    </>}
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-indigo-50 p-4">
      <strong aria-live="polite">{ids.size}명 선택 · 중복 제외 {ids.size-targets.length}명 · 발송 대상 {targets.length}명</strong>
      {editing && <button className={button} disabled={!targets.length || tooLarge} onClick={() => change("review")}>발송 전 검토 →</button>}
      {step === "review" && <button className={field} onClick={() => change("select")}>선택 수정</button>}
      {step === "running" && <button className={field} onClick={() => {stop.current=true;}}>현재 건 이후 중단</button>}
      {step === "done" && <button className={field} onClick={() => location.reload()}>목록 새로고침</button>}
    </div>
    {(step === "running" || step === "done") && <p role="status">
      {step === "running" ? "발송 중 · 창을 닫지 마세요" : "처리 종료"} · 네이버 접수 {accepted}건 · 중복 및 확인 필요 {outcomes.length-accepted}건 · 남은 대상 {targets.length-outcomes.length}건
    </p>}
    <ul className="max-h-[50vh] divide-y overflow-auto">
      {!visible.length && <li className="py-8 text-center">표시할 수신자가 없습니다.</li>}
      {visible.map(({row:r,reason}) => {
        const message = !editing && !reason && personalize(template,{organization:r.organization,contact:r.contact,title:file.title,address});
        return <li key={r.revision} className="py-3 text-sm">
          <label className="flex flex-wrap items-center gap-3">
            {editing && <input type="checkbox" disabled={!!reason} checked={ids.has(r.revision)} onChange={e => {
              const next = new Set(ids);
              if (e.target.checked) next.add(r.revision); else next.delete(r.revision);
              select(next);
            }}/>}
            <span>{r.kind==="school"?"학교":"영업기관"}</span>
            <strong>{r.organization}</strong><span>{r.contact || "담당자"}</span>
            <span className="break-all">{r.email}</span>
            <span className="ml-auto font-semibold">{reason ? label[reason] + " · 제외" :
              label[results[r.revision]] || (editing ? "승인" : step==="done" ? "미처리" : "발송 대상")}</span>
          </label>
          {message && <details className="mt-2 break-words rounded-lg bg-slate-50 p-3">
            <summary className="cursor-pointer">{message.subject}</summary>
            <p className="mt-3 whitespace-pre-wrap">{message.body}</p>
            <MailCard card={template[slot]}/>
          </details>}
        </li>;
      })}
    </ul>
    {step==="review" && <form className="flex flex-wrap items-center justify-between gap-4" onSubmit={e => {e.preventDefault(); void run();}}>
      <label><input type="checkbox" required/> 수신자, 첨부 PDF {attachments.length}개와 메일 내용을 확인했습니다. 발송 중에는 이 화면을 유지해 주세요.</label>
      <button className={button} type="submit">{targets.length}명에게 개별 발송</button>
    </form>}
  </section>;
}
