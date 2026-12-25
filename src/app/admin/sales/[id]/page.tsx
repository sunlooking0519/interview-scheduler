import { ProposalSend } from "@/features/admin/components/proposal-send";
import { isAdmin } from "../../../../../lib/supabase/admin-role";
import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { requireSalesStaff } from "@/server/admin-auth";
import { BusinessCardUploader } from "@/features/admin/components/business-card-uploader";
import { SalesContacts } from "@/features/admin/components/sales-contacts";
import { ProposalEditor } from "@/features/admin/components/proposal-editor";
import { OrganizationFollowUpEditor } from "@/features/admin/components/organization-follow-up-dialog";
import { SalesActivityTimeline } from "@/features/admin/components/sales-activity-timeline";
import { DeleteSalesOrganizationDialog } from "@/features/admin/components/delete-sales-organization-dialog";
import { buildSalesOrganizationList } from "@/features/admin/sales-organization-list";
import { koreaDateKey } from "@/features/admin/sales-follow-up";
import { followUpStatusLabels, nextActionTypeLabels } from "@/features/admin/sales-follow-up";
import { createProposal, createSalesActivity, saveMeeting, updateOrganization } from "../actions";

export const dynamic = "force-dynamic";

const stageLabels: Record<string, string> = { lead: "신규", contacted: "접촉", meeting: "상담", proposal: "제안", won: "성사", lost: "종료" };
const input = "w-full min-w-0 rounded-xl border border-slate-300 bg-white p-3 text-sm";
const label = "block text-sm font-medium text-slate-700";
const card = "rounded-2xl border border-slate-200 bg-white p-4 sm:p-6";
const localDate = (value: string | Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" }).format(new Date(value)).replace(" ", "T");
const displayDate = (value: string) => new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

export default async function OrganizationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, supabase } = await requireSalesStaff();
  const db = supabase.schema("scheduler");
  const [{ data: organization, error: organizationError }, contactsResult, meetingsResult, proposalsResult, cardsResult, activitiesResult] = await Promise.all([
    db.from("sales_organizations").select("*,sales_workspaces!inner(owner_user_id)").eq("id", id).maybeSingle(),
    db.from("sales_contacts").select("*").eq("organization_id", id).order("created_at", { ascending: false }),
    db.from("sales_meetings").select("*").eq("organization_id", id).order("starts_at", { ascending: false }),
    isAdmin(user) ? db.from("sales_proposals").select("*").eq("organization_id", id).order("updated_at", { ascending: false }) : { data: [], error: null },
    db.from("sales_business_cards").select("*").eq("organization_id", id).order("created_at", { ascending: false }),
    db.from("sales_activities").select("*").eq("organization_id", id).order("created_at", { ascending: false }).limit(1000),
  ]);
  if (organizationError || !organization) notFound();
  const loadError = contactsResult.error || meetingsResult.error || proposalsResult.error || cardsResult.error || activitiesResult.error;
  const contacts = contactsResult.data ?? [];
  const meetings = meetingsResult.data ?? [];
  const proposals = proposalsResult.data ?? [];
  const cards = cardsResult.data ?? [];
  const statusActivities = activitiesResult.data ?? [];
  const activities = [...statusActivities].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)).slice(0, 100);
  const followUpOrganization = buildSalesOrganizationList([organization], statusActivities)[0];
  const revisionsResult = await db.from("sales_activity_revisions")
    .select("id,activity_id,version,changed_at,changed_by_email,before_data,after_data")
    .eq("organization_id", id).order("changed_at", { ascending: false }).limit(1000);
  const editingEnabled = !revisionsResult.error && activities.every((activity) => typeof activity.edit_version === "number");
  const versionResults = await Promise.all(proposals.map((proposal) => db.from("sales_proposal_versions").select("id,revision_number,title,created_at").eq("proposal_id", proposal.id).order("revision_number", { ascending: false }).limit(20)));
  const signedCards = await Promise.all(cards.map(async (businessCard) => ({ ...businessCard, url: (await supabase.storage.from("sales-cards").createSignedUrl(businessCard.image_path, 60 * 5)).data?.signedUrl ?? "" })));
  const canDeleteOrganization = organization.sales_workspaces.owner_user_id === user.id && !loadError;
  const nextActionAt = organization.next_action_at ? displayDate(organization.next_action_at) : "날짜 미정";
  const interestTags = Array.isArray(organization.interest_tags) ? organization.interest_tags : [];
  const lastFollowUpRound = Number(organization.last_follow_up_round ?? 0);
  const suggestedFollowUpRound = Math.min(lastFollowUpRound + 1, 10);
  const suggestedNextRound = Math.min(suggestedFollowUpRound + 1, 10);
  const defaultNextContactId = organization.next_contact_id ?? contacts[0]?.id ?? "";
  const currentTime = new Date();
  const suggestedDueAt = new Date(currentTime);
  suggestedDueAt.setDate(suggestedDueAt.getDate() + 3);
  const defaultNextActionAt = organization.next_action_at
    ? localDate(organization.next_action_at)
    : localDate(suggestedDueAt);
  const defaultNextAction = organization.next_action ?? `${suggestedNextRound}차 후속 전화`;

  return <div className="space-y-6">
    <header className="rounded-3xl bg-slate-950 p-6 text-white sm:p-8">
      <Link href="/admin/sales" className="text-sm font-semibold text-indigo-300">← 후속 조치 큐</Link>
      <div className="mt-4 flex flex-col justify-between gap-5 lg:flex-row lg:items-end">
        <div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-indigo-500/20 px-2.5 py-1 text-xs font-bold text-indigo-200">{stageLabels[organization.stage] ?? organization.stage}</span>{lastFollowUpRound > 0 && <span className="rounded-full bg-emerald-500/20 px-2.5 py-1 text-xs font-bold text-emerald-200">{lastFollowUpRound}차 후속 완료</span>}{organization.priority === "high" && <span className="rounded-full bg-rose-500/20 px-2.5 py-1 text-xs font-bold text-rose-200">집중 관리</span>}</div><h1 className="mt-3 break-words text-3xl font-bold sm:text-4xl">{organization.name}</h1><p className="mt-2 text-sm text-slate-300">{[organization.region, organization.source && `유입: ${organization.source}`, `담당자 ${contacts.length}명`, followUpStatusLabels[organization.follow_up_status]].filter(Boolean).join(" · ")}</p></div>
        <div className="min-w-0 rounded-2xl bg-white/10 p-4 lg:w-[360px]"><p className="text-xs font-bold tracking-wide text-indigo-200">NEXT ACTION</p><p className="mt-2 font-bold">{organization.next_action || "다음 행동을 정해 주세요"}</p><p className="mt-1 text-sm text-slate-300">{organization.next_action_type ? `${nextActionTypeLabels[organization.next_action_type]} · ` : ""}{nextActionAt}</p></div>
      </div>
    </header>
    <ProposalSend kind="sales" org={id} />
    {canDeleteOrganization && <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <p className="text-sm text-slate-600">기관을 삭제하기 전에 연결된 담당자·명함·활동·제안서 기록을 확인하세요.</p>
      <DeleteSalesOrganizationDialog id={id} name={organization.name} />
    </div>}
    {loadError && <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700">일부 정보를 불러오지 못했습니다. 워크플로우 마이그레이션 적용 여부를 확인해 주세요.</p>}

    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(340px,0.9fr)]">
      <section id="quick-log" className={`${card} scroll-mt-6 border-indigo-200 shadow-sm`}>
        <p className="text-xs font-bold tracking-[0.16em] text-indigo-600">QUICK LOG</p><h2 className="mt-2 text-xl font-bold">방금 한 영업 활동 기록</h2><p className="mt-1 text-sm text-slate-500">전체 기관의 후속관리와 같은 항목으로 현재 상태를 기록합니다.</p>
        <OrganizationFollowUpEditor organization={followUpOrganization} contacts={contacts.map((contact) => ({ id: contact.id, name: contact.name, email: contact.email, phone: contact.phone, mobile: contact.mobile }))} today={koreaDateKey(new Date())} />
        <details id="advanced-activity-log" className="mt-5 scroll-mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <summary className="cursor-pointer text-sm font-bold text-indigo-700">후속 차수·다음 행동 상세 기록</summary>
          <p className="mt-2 text-xs text-slate-600">1차 메일, 2차 연락, 다음 행동 기한을 관리할 때 사용합니다.</p>
        <form action={createSalesActivity} className="mt-5 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="organization_id" value={id}/>
          <label className={label}>활동 유형<select name="activity_type" defaultValue={lastFollowUpRound === 0 ? "email" : "call"} className={`${input} mt-1`}><option value="visit">방문</option><option value="call">전화</option><option value="email">메일</option><option value="proposal">제안서 발송</option><option value="meeting">상담·미팅</option><option value="note">내부 메모</option></select></label>
          <label className={label}>담당자<select name="contact_id" defaultValue={defaultNextContactId} className={`${input} mt-1`}><option value="">기관 공통 / 미지정</option>{contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}{contact.title ? ` · ${contact.title}` : ""}</option>)}</select></label>
          <label className={label}>후속 차수<select name="follow_up_round" defaultValue={String(suggestedFollowUpRound)} className={`${input} mt-1`}><option value="">일반 활동</option>{[1, 2, 3, 4, 5].map((round) => <option key={round} value={round}>{round}차 후속</option>)}</select></label>
          <label className={label}>후속 상태<select name="follow_up_status" defaultValue="pending" className={`${input} mt-1`}>{Object.entries(followUpStatusLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          <label className={label}>반응<select name="reaction" defaultValue="neutral" className={`${input} mt-1`}><option value="interested">관심 높음</option><option value="reviewing">검토 중</option><option value="waiting">시기 대기</option><option value="neutral">보통</option><option value="no_budget">예산 없음</option><option value="not_interested">관심 없음</option><option value="no_response">응답 없음</option></select></label>
          <label className={label}>활동 일시<input type="datetime-local" name="occurred_at" required defaultValue={localDate(new Date())} className={`${input} mt-1`}/></label>
          <label className={`${label} sm:col-span-2`}>무슨 이야기를 했나요?<textarea name="summary" required rows={4} maxLength={5000} placeholder="예: 내년 상반기 20명 대상 AICE 과정에 관심. 11월 예산 편성 전에 커리큘럼과 견적 요청." className={`${input} mt-1`}/></label>
          <div className="rounded-xl bg-indigo-50 p-3 sm:col-span-2"><p className="text-sm font-bold text-indigo-950">다음 행동 예약</p><p className="mt-1 text-xs text-indigo-700">1차 메일 기록 후에는 2차 연락 방식과 기한을 함께 저장해야 대시보드 작업 큐에 나타납니다.</p><div className="mt-3 grid gap-3 sm:grid-cols-2"><label className={label}>다음에 할 일<input name="next_action" maxLength={500} defaultValue={defaultNextAction} placeholder="예: 2차 후속 전화" className={`${input} mt-1`}/></label><label className={label}>연락 방식<select name="next_action_type" defaultValue={organization.next_action_type ?? "call"} className={`${input} mt-1`}>{Object.entries(nextActionTypeLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label className={label}>언제까지<input type="datetime-local" name="next_action_at" defaultValue={defaultNextActionAt} className={`${input} mt-1`}/></label><label className={label}>다음 담당자<select name="next_contact_id" defaultValue={defaultNextContactId} className={`${input} mt-1`}><option value="">기관 공통 / 미지정</option>{contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}{contact.title ? ` · ${contact.title}` : ""}</option>)}</select></label><label className={label}>활동 후 단계<select name="stage" defaultValue={organization.stage} className={`${input} mt-1`}><option value="lead">신규</option><option value="contacted">접촉</option><option value="meeting">상담</option><option value="proposal">제안</option><option value="won">성사</option><option value="lost">종료</option></select></label></div></div>
          <button className="rounded-xl bg-indigo-600 px-5 py-3 font-bold text-white sm:col-span-2 sm:justify-self-start">활동 저장 · 다음 행동 반영</button>
        </form>
        </details>
      </section>

      <section className={card}>
        <SalesActivityTimeline activities={activities} contacts={contacts.map((contact) => ({ id: contact.id, name: contact.name }))} revisions={revisionsResult.data ?? []} editingEnabled={editingEnabled} canDelete={organization.sales_workspaces.owner_user_id === user.id && !loadError} />
      </section>
    </div>

    <details className={`${card} group`} open={!organization.region || !organization.next_action}>
      <summary className="flex cursor-pointer list-none items-center justify-between"><div><h2 className="text-lg font-bold">영업 맥락 · 기관 정보</h2><p className="mt-1 text-sm text-slate-500">검색과 우선순위 판단에 필요한 공통 정보입니다.</p></div><span className="text-sm font-bold text-indigo-700 group-open:hidden">펼치기 +</span><span className="hidden text-sm font-bold text-indigo-700 group-open:inline">접기</span></summary>
      <form action={updateOrganization} className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><input type="hidden" name="id" value={id}/><label className={label}>기관명<input name="name" required maxLength={200} defaultValue={organization.name} className={`${input} mt-1`}/></label><label className={label}>유형<select name="kind" defaultValue={organization.kind} className={`${input} mt-1`}><option value="institution">기관</option><option value="school">학교</option><option value="other">기타</option></select></label><label className={label}>진행 단계<select name="stage" defaultValue={organization.stage} className={`${input} mt-1`}>{Object.entries(stageLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label className={label}>지역<input name="region" maxLength={120} defaultValue={organization.region ?? ""} placeholder="예: 광주, 나주" className={`${input} mt-1`}/></label><label className={label}>우선순위<select name="priority" defaultValue={organization.priority ?? "normal"} className={`${input} mt-1`}><option value="high">집중</option><option value="normal">일반</option><option value="low">낮음</option></select></label><label className={label}>유입 경로<input name="source" maxLength={200} defaultValue={organization.source ?? ""} placeholder="예: 현장 방문, 소개" className={`${input} mt-1`}/></label><label className={`${label} sm:col-span-2 lg:col-span-3`}>관심 프로그램<input name="interest_tags" maxLength={1000} defaultValue={interestTags.join(", ")} placeholder="쉼표로 구분: AICE, 시니어 스마트폰, 교구" className={`${input} mt-1`}/></label><label className={label}>후속 상태<select name="follow_up_status" defaultValue={organization.follow_up_status ?? "pending"} className={`${input} mt-1`}>{Object.entries(followUpStatusLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label className={label}>다음 연락 방식<select name="next_action_type" defaultValue={organization.next_action_type ?? ""} className={`${input} mt-1`}><option value="">미정</option>{Object.entries(nextActionTypeLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label><label className={label}>다음 담당자<select name="next_contact_id" defaultValue={organization.next_contact_id ?? ""} className={`${input} mt-1`}><option value="">기관 공통 / 미지정</option>{contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}</option>)}</select></label><label className={`${label} sm:col-span-2`}>현재 다음 행동<input name="next_action" maxLength={500} defaultValue={organization.next_action ?? ""} className={`${input} mt-1`}/></label><label className={label}>다음 행동 기한<input name="next_action_at" type="datetime-local" defaultValue={organization.next_action_at ? localDate(organization.next_action_at) : ""} className={`${input} mt-1`}/></label><label className={label}>웹사이트<input name="website" defaultValue={organization.website ?? ""} className={`${input} mt-1`}/></label><label className={`${label} sm:col-span-2`}>주소<input name="address" defaultValue={organization.address ?? ""} className={`${input} mt-1`}/></label><label className={`${label} sm:col-span-2 lg:col-span-3`}>종료 사유<input name="lost_reason" maxLength={1000} defaultValue={organization.lost_reason ?? ""} placeholder="예산 없음, 기존 업체 이용, 시기 불일치 등" className={`${input} mt-1`}/></label><label className={`${label} sm:col-span-2 lg:col-span-3`}>기관 메모<textarea name="notes" defaultValue={organization.notes ?? ""} rows={4} className={`${input} mt-1`}/></label><button className="rounded-xl bg-slate-900 px-5 py-3 font-semibold text-white sm:justify-self-start">기관 정보 저장</button></form>
    </details>

    <SalesContacts organizationId={id} contacts={contacts} cards={signedCards} canMove={organization.sales_workspaces.owner_user_id === user.id && !loadError} />

    <details className={`${card} group`}><summary className="flex cursor-pointer list-none items-center justify-between"><div><h2 className="text-lg font-bold">미팅 일정 <span className="text-indigo-600">{meetings.length}</span></h2><p className="mt-1 text-sm text-slate-500">확정 일정은 연결된 Google 기본 캘린더에 반영됩니다.</p></div><span className="text-sm font-bold text-indigo-700 group-open:hidden">관리하기 +</span><span className="hidden text-sm font-bold text-indigo-700 group-open:inline">접기</span></summary><div className="mt-4 space-y-3">{meetings.map((meeting) => <form key={meeting.id} action={saveMeeting} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2"><input type="hidden" name="id" value={meeting.id}/><input type="hidden" name="organization_id" value={id}/><input name="title" required defaultValue={meeting.title} aria-label="미팅 제목" className={`${input} sm:col-span-2`}/><label className={label}>시작 (한국시간)<input type="datetime-local" required name="starts_at" defaultValue={localDate(meeting.starts_at)} className={`${input} mt-1`}/></label><label className={label}>종료 (한국시간)<input type="datetime-local" required name="ends_at" defaultValue={localDate(meeting.ends_at)} className={`${input} mt-1`}/></label><select name="contact_id" defaultValue={meeting.contact_id ?? ""} aria-label="담당자" className={input}><option value="">담당자 선택 안 함</option>{contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}</option>)}</select><select name="status" defaultValue={meeting.status} aria-label="미팅 상태" className={input}><option value="scheduled">예정</option><option value="completed">완료</option><option value="cancelled">취소</option></select><input name="location" defaultValue={meeting.location ?? ""} placeholder="장소 또는 화상회의 링크" className={`${input} sm:col-span-2`}/><textarea name="notes" defaultValue={meeting.notes ?? ""} placeholder="미팅 기록" className={`${input} sm:col-span-2`}/><button className="rounded-xl border border-indigo-300 px-4 py-2 text-sm font-semibold text-indigo-700 sm:justify-self-start">미팅 수정</button></form>)}</div><form action={saveMeeting} className="mt-4 grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-2"><input type="hidden" name="organization_id" value={id}/><input name="title" required placeholder="새 미팅 제목" className={`${input} sm:col-span-2`}/><label className={label}>시작 (한국시간)<input type="datetime-local" required name="starts_at" className={`${input} mt-1`}/></label><label className={label}>종료 (한국시간)<input type="datetime-local" required name="ends_at" className={`${input} mt-1`}/></label><select name="contact_id" className={input}><option value="">담당자 선택 안 함</option>{contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}</option>)}</select><input name="location" placeholder="장소 또는 링크" className={input}/><textarea name="notes" placeholder="미팅 기록" className={`${input} sm:col-span-2`}/><button className="rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white sm:justify-self-start">미팅 추가</button></form></details>

    {isAdmin(user) && <details className={`${card} group`}><summary className="flex cursor-pointer list-none items-center justify-between"><div><h2 className="text-lg font-bold">제안서 <span className="text-indigo-600">{proposals.length}</span></h2><p className="mt-1 text-sm text-slate-500">제안 내용을 자동 저장하고 이전 버전으로 복원합니다.</p></div><span className="text-sm font-bold text-indigo-700 group-open:hidden">관리하기 +</span><span className="hidden text-sm font-bold text-indigo-700 group-open:inline">접기</span></summary><div className="mt-4 space-y-4">{proposals.map((proposal, index) => <ProposalEditor key={proposal.id} proposal={{ id: proposal.id, title: proposal.title, body: proposal.body, revision: proposal.revision_number }} versions={versionResults[index].data ?? []}/>)}</div><form action={createProposal} className="mt-4 flex flex-col gap-2 sm:flex-row"><input type="hidden" name="organization_id" value={id}/><input name="title" required placeholder="새 제안서 제목" className={input}/><button className="shrink-0 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white">제안서 추가</button></form></details>}

    <details className={`${card} group`}><summary className="flex cursor-pointer list-none items-center justify-between"><div><h2 className="text-lg font-bold">명함 사진 · OCR <span className="text-indigo-600">{signedCards.length}</span></h2><p className="mt-1 text-sm text-slate-500">추가 담당자의 명함도 같은 기관에 연결할 수 있습니다.</p></div><span className="text-sm font-bold text-indigo-700 group-open:hidden">관리하기 +</span><span className="hidden text-sm font-bold text-indigo-700 group-open:inline">접기</span></summary><div className="mt-4"><BusinessCardUploader organizationId={id} contacts={contacts}/></div><div className="mt-4 grid gap-3 sm:grid-cols-2">{signedCards.map((businessCard) => { const fields = businessCard.ocr_fields as Record<string, string> | null; return <article key={businessCard.id} className="rounded-xl border border-slate-200 p-3">{businessCard.url && <a href={businessCard.url} target="_blank" rel="noopener noreferrer"><Image src={businessCard.url} alt="저장된 명함" width={600} height={400} unoptimized className="max-h-52 w-full rounded-lg object-contain"/></a>}<dl className="mt-2 grid grid-cols-[70px_1fr] gap-1 text-sm">{Object.entries({ name: "이름", organization: "기관", title: "직책", phone: "전화", mobile: "휴대폰", email: "이메일" }).map(([key, text]) => fields?.[key] ? <div key={key} className="col-span-2 grid grid-cols-subgrid"><dt className="text-slate-500">{text}</dt><dd className="break-all">{fields[key]}</dd></div> : null)}</dl></article>; })}</div></details>
  </div>;
}
