import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";
import { redirect } from "next/navigation";

import { mailConfiguration, officialMail, verifyNaver } from "@/server/naver-smtp";
import { SmtpCheck } from "./smtp-check";

const smtpLabels = {
  ready: "환경변수 등록됨 · 인증 검사 가능",
  missing: "네이버 메일 계정 또는 앱 비밀번호가 설정되지 않았습니다.",
  mismatch: "설정된 계정이 공식 메일 주소와 다릅니다.",
  verified: "SMTP 인증 성공",
  rejected: "인증이 거절됐습니다. 앱 비밀번호와 SMTP 허용 설정을 확인하세요.",
  unreachable: "연결에 실패했습니다. 잠시 후 다시 확인하세요.",
};

async function checkMail() {
  "use server";
  await requireAdmin();
  return smtpLabels[await verifyNaver()];
}

const messages = {
  uploaded: "등록했습니다. 내용을 확인한 뒤 발송용으로 지정하세요.",
  saved: "변경 사항을 저장했습니다.",
  invalid: "제목과 파일을 확인하세요. 최대 4MB의 PDF만 등록할 수 있습니다.",
  error: "저장하지 못했습니다. 보관함 설정과 접근 권한을 확인하세요.",
};
const field = "mt-1 block w-full rounded-xl border border-slate-300 bg-white p-3 text-sm";
const button = "rounded-xl bg-indigo-700 px-5 py-3 text-sm font-semibold text-white";
const panel = "rounded-2xl border border-slate-200 bg-white p-5 space-y-4";

async function edit(form: FormData) {
  "use server";
  const { supabase } = await requireAdmin();
  const title = String(form.get("title") ?? "").trim();
  const guidance = String(form.get("guidance") ?? "").trim();
  const enabled = form.get("enabled") === "on";
  const { error } = await supabase.schema("scheduler").from("proposal_library")
    .update({ title, guidance, enabled }).eq("id", String(form.get("id"))).select("id").single();
  redirect("/admin/proposals?result=" + (error ? "error" : "saved"));
}

function Fields({ title, guidance }: { title?: string; guidance?: string }) {
  return <>
    <label className="block text-sm font-semibold">공개 제목<input className={field} name="title" required maxLength={120} defaultValue={title} placeholder="초등학교 방과후 프로그램 제안서" /></label>
    <label className="block text-sm font-semibold">강사용 안내 문구<textarea className={field} name="guidance" maxLength={500} defaultValue={guidance} placeholder="발송 대상과 사용 시기를 적어 주세요." /></label>
  </>;
}

export default async function Library({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  const { supabase } = await requireAdmin();
  const { result } = await searchParams;
  const { data, error } = await supabase.schema("scheduler").from("proposal_library")
    .select("id,title,guidance,enabled,created_at").order("created_at", { ascending: false });
  return <div className="w-full min-w-0 space-y-5 text-slate-900">
    <header><p className="text-sm font-semibold text-indigo-700">최고관리자 전용</p>
      <h1 className="my-2 text-3xl font-bold">제안서 보관함</h1>
      <p className="text-sm text-slate-600">원본은 최고관리자만 열람할 수 있습니다. 수정한 PDF는 새 파일로 등록하고 이전 파일은 사용 중지하세요.</p>
      <Link className="mt-4 inline-block rounded-xl bg-indigo-700 px-4 py-3 text-sm font-semibold text-white" href="/admin/proposals/recipients">수신 이메일 승인 관리 →</Link>
      <Link className="ml-3 mt-4 inline-block rounded-xl border border-indigo-300 bg-white px-4 py-3 text-sm font-semibold text-indigo-700" href="/admin/proposals/templates">메일 양식 관리 →</Link>
      <Link className="ml-3 mt-4 inline-block rounded-xl border border-indigo-300 bg-white px-4 py-3 text-sm font-semibold text-indigo-700" href="/admin/proposals/history">발송 내역 →</Link>
      <Link className="mt-3 inline-flex rounded-xl border border-indigo-200 bg-white px-4 py-3 text-sm font-bold text-indigo-700" href="/admin/proposals/batch">제안서 일괄 발송 →</Link>
      <Link className="mt-3 inline-flex rounded-xl border border-indigo-200 bg-white px-4 py-3 text-sm font-bold text-indigo-700" href="/admin/proposals/follow-up">회신 및 후속 영업 →</Link>
      <Link className="mt-3 inline-flex rounded-xl border border-indigo-200 bg-white px-4 py-3 text-sm font-bold text-indigo-700" href="/admin/proposals/stats">발송 통계 →</Link>
    </header>
    {result && Object.hasOwn(messages,result) && <p role="status" className="rounded-xl bg-indigo-50 p-4">{messages[result as keyof typeof messages]}</p>}
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(22rem,30%)_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-4">
        <form className={panel} method="post" encType="multipart/form-data" action="/admin/proposals/file">
          <h2 className="text-xl font-bold">새 제안서 등록</h2>
          <Fields />
          <label className="block text-sm font-semibold">PDF 원본 · 최대 4MB<input className={field} type="file" name="pdf" required accept="application/pdf" /></label>
          <button className={button} disabled={!!error}>비공개로 등록</button>
        </form>
        <section className="rounded-2xl bg-slate-100 p-5 text-sm">
          <h2 className="font-bold">총국 공식 메일</h2>
          <p className="my-2">발신 및 회신 예정 주소<br/>{officialMail}</p>
          <SmtpCheck check={checkMail} initial={smtpLabels[mailConfiguration()]} />
        </section>
      </aside>
      <section className="space-y-4">
        <h2 className="text-xl font-bold">등록한 제안서 · {data?.length ?? 0}건</h2>
        {error ? <p role="alert">보관함을 불러오지 못했습니다.</p> : !data.length && <p className={panel}>아직 등록한 제안서가 없습니다.</p>}
        {data?.map(item => <article className={panel} key={item.id}>
          <div className="flex justify-between text-sm text-slate-600">
            <span>{new Date(item.created_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</span>
            <strong className="text-indigo-700">{item.enabled ? "발송용" : "사용 중지"}</strong>
          </div>
          <h3 className="break-words text-lg font-bold">{item.title}</h3>
          <p className="whitespace-pre-wrap text-sm">{item.guidance}</p>
          <div className="flex gap-5 text-sm font-semibold text-indigo-700">
            <a href={"/admin/proposals/file?id="+item.id} target="_blank" rel="noopener noreferrer">PDF 미리보기 ↗</a>
            <a href={"/admin/proposals/file?download&id="+item.id}>다운로드</a>
          </div>
          <details><summary className="cursor-pointer text-sm font-semibold">정보 및 사용 상태 변경</summary>
            <form action={edit} className="mt-4 space-y-4">
              <input type="hidden" name="id" value={item.id} />
              <Fields title={item.title} guidance={item.guidance} />
              <label className="block"><input type="checkbox" name="enabled" defaultChecked={item.enabled} /> 발송용으로 지정</label>
              <button className={button}>변경 저장</button>
            </form>
          </details>
        </article>)}
      </section>
    </div>
  </div>;
}
