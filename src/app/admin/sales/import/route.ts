import { createHash } from "node:crypto";
import { requireSalesStaff } from "@/server/admin-auth";
import { loadSalesOrganizationData } from "@/server/sales-organization-data";
import { buildSalesExportRows, type SalesExportColumn } from "@/features/admin/sales-export";
import { salesExportColumns } from "@/features/admin/sales-export";
import { compareSalesImport, matchLegacySalesImport, parseSalesImport } from "@/server/sales-import";
import { koreaDateKey } from "@/features/admin/sales-follow-up";

export const runtime = "nodejs";
export const maxDuration = 60;
const maxBytes = 5 * 1024 * 1024;
const filters = { query: "", category: "", region: "", contact: "" };
const proposal: Record<string, string> = { "미제출": "not_submitted", "제출 예정": "planned", "제출 완료": "submitted" };
const reaction: Record<string, string> = { "관심 높음": "interested", "검토 중": "reviewing", "시기 대기": "waiting", "보통": "neutral",
  "예산 없음": "no_budget", "관심 없음": "not_interested", "응답 없음": "no_response" };
const method: Record<string, string> = { "방문": "visit", "전화": "call", "이메일": "email", "지인 소개": "referral" };
const labels = Object.fromEntries(salesExportColumns);

export async function POST(request: Request) {
  const { user, supabase } = await requireSalesStaff();
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "잘못된 요청입니다." }, { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes + 8192)
    return Response.json({ error: "5MB 이하 파일을 선택해 주세요." }, { status: 413 });
  let form: FormData;
  try { form = await request.formData(); }
  catch { return Response.json({ error: "파일을 읽지 못했습니다." }, { status: 400 }); }
  const upload = form.get("file");
  const mode = form.get("mode");
  if (!(upload instanceof File) || !["preview", "apply"].includes(String(mode))
    || !upload.name.toLowerCase().endsWith(".xlsx") || upload.size < 4 || upload.size > maxBytes)
    return Response.json({ error: "5MB 이하의 .xlsx 파일을 선택해 주세요." }, { status: 400 });
  const buffer = Buffer.from(await upload.arrayBuffer());
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b)
    return Response.json({ error: "올바른 엑셀 파일이 아닙니다." }, { status: 400 });
  let parsed: Awaited<ReturnType<typeof parseSalesImport>>;
  try { parsed = await parseSalesImport(buffer); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "엑셀을 읽지 못했습니다." }, { status: 400 }); }
  const data = await loadSalesOrganizationData(supabase, user.id);
  if (data.loadError) return Response.json({ error: "내 기관 현황을 불러오지 못했습니다." }, { status: 503 });
  const columns = parsed.rows[0].columns;
  const exported = buildSalesExportRows(data.rows, data.contacts, filters, columns);
  const byId = new Map(data.rows.map((organization, index) => {
    const people = data.contacts.filter((contact) => contact.organization_id === organization.id);
    const activityAt = data.activities.filter((activity) => activity.organization_id === organization.id)
      .map((activity) => activity.edited_at && activity.edited_at > activity.created_at ? activity.edited_at : activity.created_at).sort().at(-1) ?? null;
    return [organization.id, {
      ownerId: organization.sales_workspaces?.owner_user_id ?? organization.created_by ?? "", name: organization.name, updatedAt: organization.updated_at, activityAt,
      values: Object.fromEntries(columns.map((column, position) => [column, exported[index]?.[position] instanceof Date
        ? (exported[index][position] as Date).toISOString().slice(0, 10) : String(exported[index]?.[position] ?? "")])) as Partial<Record<SalesExportColumn, string>>,
      contacts: people.map((person) => ({ id: person.id, name: person.name, phone: person.phone ?? "", mobile: person.mobile ?? "", email: person.email ?? "" })),
    }] as const;
  }));
  const legacyMatch = parsed.legacy ? matchLegacySalesImport(parsed.rows, byId, user.id) : null;
  const comparison = compareSalesImport(legacyMatch?.matched ?? parsed.rows, byId, user.id);
  if (legacyMatch) comparison.issues.push(...legacyMatch.issues);
  const skipped = new Set(comparison.issues.map((issue) => issue.row)).size;
  const fingerprint = createHash("sha256").update(parsed.digest).update(JSON.stringify({ plans: comparison.plans, issues: comparison.issues,
    rows: data.rows.map((row) => [row.id, row.updated_at]), contacts: data.contacts, activities: data.activities.map((a) => [a.id, a.created_at, a.edited_at]) })).digest("hex");
  const preview = { total: parsed.rows.length, changed: comparison.plans.length, unchanged: comparison.unchanged, legacy: parsed.legacy,
    issueCount: skipped, issues: comparison.issues.slice(0, 50),
    changes: comparison.plans.map((plan) => ({ row: plan.row, organization: plan.organization,
      fields: [...plan.changes.map((change) => `${labels[change.field]}: ${change.before || "미기록"} → ${change.after}`),
        ...plan.contacts.flatMap((contact) => Object.entries(contact.changes).map(([key, value]) => `담당자 ${key}: ${contact.before[key] || "미기록"} → ${value}`)),
        ...(plan.note ? [`새 상담 내용: ${plan.note.slice(0, 120)}${plan.note.length > 120 ? "…" : ""}`] : [])] })), fingerprint };
  if (mode === "preview") return Response.json(preview, { headers: { "Cache-Control": "no-store" } });
  if (parsed.legacy && form.get("acknowledgeLegacy") !== "yes")
    return Response.json({ error: "기존 파일의 기관명 매칭과 변경 내용을 확인해 주세요." }, { status: 400 });
  if (form.get("fingerprint") !== fingerprint)
    return Response.json({ error: "파일 또는 웹 데이터가 변경됐습니다. 다시 미리보기를 확인해 주세요." }, { status: 409 });
  if (skipped && form.get("skipIssues") !== "yes")
    return Response.json({ error: "확인 필요 행을 제외할지 선택해 주세요.", ...preview }, { status: 400 });
  if (!comparison.plans.length) return Response.json({ applied: true, changed: 0, unchanged: comparison.unchanged, skipped });
  const operations = comparison.plans.map((plan) => {
    const live = data.rows.find((row) => row.id === plan.organizationId)!;
    const modified = Object.fromEntries(plan.changes.map((change) => [change.field, change.after]));
    const effective = (column: SalesExportColumn, fallback: string) => modified[column] ?? fallback;
    const proposed = effective("proposalStatus", live.proposalStatus ? ({ not_submitted: "미제출", planned: "제출 예정", submitted: "제출 완료" }[live.proposalStatus] ?? "") : "");
    const reacted = effective("reaction", live.reaction ? ({ interested: "관심 높음", reviewing: "검토 중", waiting: "시기 대기", neutral: "보통", no_budget: "예산 없음", not_interested: "관심 없음", no_response: "응답 없음" }[live.reaction] ?? "") : "");
    const contacted = effective("contactMethod", { visit: "방문", call: "전화", email: "이메일", referral: "지인 소개" }[live.contactMethod] ?? "방문");
    return { organizationId: plan.organizationId, expectedUpdatedAt: plan.expectedUpdatedAt,
      expectedActivityAt: plan.expectedActivityAt, changes: modified, note: plan.note, contacts: plan.contacts,
      state: { visitDate: effective("visitDate", live.visitDate ?? ""), updateDate: modified.updatedDate ?? koreaDateKey(new Date()), region: effective("region", live.contactRegion),
        proposalStatus: proposal[proposed] ?? null, reaction: reaction[reacted] ?? null, contactMethod: method[contacted] ?? null } };
  });
  const { data: applied, error } = await supabase.schema("scheduler").rpc("apply_sales_excel_import", { p_digest: parsed.digest, p_rows: operations });
  if (error) return Response.json({ error: ["42883", "PGRST202"].includes(error.code) ? "영업 엑셀 업로드 SQL을 먼저 적용해 주세요."
    : error.code === "40001" ? "업로드 중 웹 데이터가 변경됐습니다. 다시 미리보기를 확인해 주세요."
    : "엑셀 변경을 반영하지 못했습니다. 파일과 기관 정보를 확인해 주세요." }, { status: 409 });
  return Response.json({ applied: true, changed: applied, unchanged: comparison.unchanged, skipped }, { headers: { "Cache-Control": "no-store" } });
}
