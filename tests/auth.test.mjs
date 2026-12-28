import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import * as crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server.js";

function load(path, imports) {
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports, crypto, FormData, File, Response, console, process, Buffer, URL, URLSearchParams, AbortSignal,
    fetch: imports.__fetch, document: imports.__document,
    createImageBitmap: imports.__createImageBitmap,
    require(name) {
      if (name.endsWith("/admin-role") && name in imports) return {
        ...imports[name], isSalesStaff: imports[name].isSalesStaff ?? imports[name].isInterviewStaff ?? imports[name].isAdmin,
      };
      if (name === "@/server/admin-auth" && name in imports) return {
        ...imports[name], requireSalesStaff: imports[name].requireSalesStaff ?? imports[name].requireAdmin,
      };
      if (name === "@/server/calendar-sync" && !(name in imports)) return { scheduleCalendarSync() {} };
      if (name === "@/features/admin/sales-follow-up" && !(name in imports)) return load("src/features/admin/sales-follow-up.ts", {});
      if ((name === "@/features/admin/sales-contact-state" || name === "./sales-contact-state") && !(name in imports)) return load("src/features/admin/sales-contact-state.ts", {});
      if (name === "@/features/admin/sales-organization-list" && !(name in imports)) return load("src/features/admin/sales-organization-list.ts", {
        "./sales-follow-up": load("src/features/admin/sales-follow-up.ts", {}),
      });
      if (name === "@/server/resumes" && !(name in imports)) return {};
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
  });
  return exports;
}

const { isAdmin, isInterviewStaff, isSalesStaff } = load("lib/supabase/admin-role.ts", {});
const timeSlots = load("src/features/booking/time-slots.ts", {});
const bookingDates = load("src/features/booking/dates.ts", {});
const interviewOwner = load("src/features/booking/interview-owner.ts", {});
const admin = { id: "admin-id", email: "admin@example.com", app_metadata: { role: "admin" } };
const redirect = (path) => { throw new Error(`REDIRECT:${path}`); };

test("candidate time picker renders only open slots", () => {
  const { TimeButtons } = load("src/features/booking/components/time-buttons.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "@/features/booking/time-slots": timeSlots,
  });
  const markup = renderToStaticMarkup(TimeButtons({ selected: "", available: ["12:00"], onSelect() {} }));
  assert.match(markup, /12:00/);
  assert.doesNotMatch(markup, /9:00|오전|예약 불가/);
  const empty = renderToStaticMarkup(TimeButtons({ selected: "", available: [], onSelect() {} }));
  assert.doesNotMatch(empty, /<button/);
});

test("promotion requests match one hired reservation and reject mismatched identity", () => {
  const { matchingHiredCandidate } = load("src/features/admin/promotion-request.ts", {});
  const hired = { id: 12, name: "홍길동", phone: "010-1234-5678", email: null, hired_at: "2026-10-25T00:00:00Z" };
  const candidate = { id: 13, name: "김영희", phone: "010-2222-3333", email: "teacher@example.com", hired_at: null };
  assert.equal(matchingHiredCandidate([hired, candidate], "홍길동", "01012345678", "new@example.com")?.id, 12);
  assert.equal(matchingHiredCandidate([hired, candidate], "홍길동", "01099999999", "new@example.com"), null);
  assert.equal(matchingHiredCandidate([hired, candidate], "김영희", "01022223333", "teacher@example.com"), null);
  assert.equal(matchingHiredCandidate([{ ...hired, email: "other@example.com" }], "홍길동", "01012345678", "new@example.com"), null);
  assert.equal(matchingHiredCandidate([hired, { ...hired, id: 14 }], "홍길동", "01012345678", "new@example.com"), null);
});

test("sales dashboard prioritizes overdue follow-ups and distinguishes activity dates from scheduled work", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { buildSalesDashboard } = load("src/features/admin/sales-dashboard-model.ts", { "./sales-follow-up": followUp });
  const base = { stage: "contacted", priority: "normal", address: null, next_action_type: null, next_contact_id: null, last_follow_up_round: 0, follow_up_status: "pending" };
  const organizations = [
    { ...base, id: "late", name: "가 기관", next_action: "전화", next_action_at: "2026-10-26T16:00:00+09:00" },
    { ...base, id: "today", name: "나 기관", next_action: "이메일", next_action_at: "2026-10-27T09:00:00+09:00" },
    { ...base, id: "card", name: "다 기관", next_action: null, next_action_at: null },
  ];
  const result = buildSalesDashboard({ organizations, contacts: [], cards: [{ id: "card-1", organization_id: "card", contact_id: null, created_at: "2026-10-27T00:00:00Z" }], visits: [],
    monthActivities: [{ id: "activity", organization_id: "late", contact_id: null, activity_type: "visit", occurred_at: "2026-10-25T18:00:00Z", created_at: "2026-10-27T01:00:00Z", summary: "방문", follow_up_round: null }], meetings: [], today: "2026-10-27", month: "2026-10" });
  assert.deepEqual(Array.from(result.tasks, (task) => task.id), ["next:late", "next:today", "visit:card-1"]);
  assert.equal(result.counts.overdue, 1);
  assert.equal(result.counts.today, 1);
  assert.equal(result.counts.missingVisit, 1);
  assert.equal(result.events.find((event) => event.id === "activity:activity").date, "2026-10-26");
  assert.equal(result.events.find((event) => event.id === "next:late").type, "due");
});

test("all sales organizations sort by saved update time and retain the latest recorded statuses", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { buildSalesOrganizationList } = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const organizations = [
    { id: "a", name: "가 기관", region: "광주", updated_at: "2026-11-01T00:00:00Z" },
    { id: "b", name: "나 기관", region: null, updated_at: "2026-11-01T01:00:00Z" },
    { id: "c", name: "다 기관", region: null, updated_at: "2026-11-01T02:00:00Z" },
  ];
  const activities = [
    { organization_id: "a", created_at: "2026-11-01T04:00:00Z", occurred_at: "2026-10-28T03:00:00Z", activity_type: "visit", summary: "새로운 상담", visit_region: "광주 북구", contact_method: "call", reaction: "reviewing", proposal_status: null },
    { organization_id: "a", created_at: "2026-11-01T03:00:00Z", occurred_at: "2026-10-20T03:00:00Z", activity_type: "visit", summary: "기존 상담", reaction: "interested", proposal_status: "submitted" },
  ];
  const rows = buildSalesOrganizationList(organizations, activities);
  assert.equal(rows.map((row) => row.id).join(","), "a,c,b");
  assert.equal(rows[0].lastUpdatedAt, "2026-11-01T04:00:00Z");
  assert.equal(rows[0].reaction, "reviewing");
  assert.equal(rows[0].proposalStatus, "submitted");
  assert.equal(rows[0].visitDate, "2026-10-28");
  assert.equal(rows[0].contactRegion, "광주 북구");
  assert.equal(rows[0].contactMethod, "call");
  assert.equal(rows[0].notes, "새로운 상담");
  assert.equal(rows[1].proposalStatus, null);
});

test("a workspace backfill does not make every institution look updated today, while a new card sorts first", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { buildSalesOrganizationList } = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const organizations = [
    { id: "old", name: "기존 기관", region: null, created_at: "2026-10-01T00:00:00Z", updated_at: "2026-11-08T02:00:00Z" },
    { id: "active", name: "상담 기관", region: null, created_at: "2026-10-02T00:00:00Z", updated_at: "2026-11-08T02:00:00Z" },
    { id: "new-card", name: "새 명함 기관", region: null, created_at: "2026-10-03T00:00:00Z", updated_at: "2026-11-08T02:00:00Z" },
  ];
  const activities = [{ organization_id: "active", created_at: "2026-11-06T03:00:00Z", activity_type: "visit", summary: "상담", reaction: "interested", proposal_status: "planned" }];
  const cards = [{ organization_id: "new-card", created_at: "2026-11-08T04:00:00Z" }];
  const rows = buildSalesOrganizationList(organizations, activities, cards);
  assert.deepEqual(rows.map((row) => row.id), ["new-card", "active", "old"]);
  assert.equal(rows[0].lastUpdatedAt, "2026-11-08T04:00:00Z");
  assert.equal(rows[1].lastUpdatedAt, "2026-11-06T03:00:00Z");
  assert.equal(rows[2].lastUpdatedAt, "2026-10-01T00:00:00Z");
});

test("follow-up keeps the prior note visible while recording only new changes", () => {
  const { planSalesContactState, automaticSalesSummaryPrefix } = load("src/features/admin/sales-contact-state.ts", {});
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { buildSalesOrganizationList } = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const previous = { visitDate: "2026-11-03", contactRegion: "광주", proposalStatus: "planned",
    reaction: "interested", contactMethod: "visit", managementUpdatedOn: "2026-11-07", notes: "1년치프로그램요청" };
  const next = { visitDate: "2026-11-03", contactRegion: "광주", proposalStatus: "planned",
    reaction: "interested", contactMethod: "visit", updateDate: "2026-11-08", note: "" };
  assert.equal(planSalesContactState(previous, next).summary, "");
  assert.equal(planSalesContactState(previous, { ...next, note: previous.notes }).summary, "");
  const status = planSalesContactState(previous, { ...next, proposalStatus: "submitted" });
  assert.match(status.summary, /^상태 변경 · 제안서 제출: 제출 예정 → 제출 완료$/);
  assert.doesNotMatch(status.summary, /1년치프로그램요청/);
  assert.equal(planSalesContactState(previous, { ...next, note: "견적서 요청" }).summary, "견적서 요청");
  assert.match(planSalesContactState(previous, { ...next, updateDateChanged: true }).summary, /업데이트 날짜: 2026-11-07 → 2026-11-08/);
  const organization = { id: "a", name: "기관", region: "광주", updated_at: "2026-11-03T00:00:00Z" };
  const activities = [
    { organization_id: "a", created_at: "2026-11-08T00:00:00Z", occurred_at: "2026-11-03T03:00:00Z", activity_type: "visit", summary: status.summary, reaction: "interested", proposal_status: "submitted", management_updated_on: "2026-11-08" },
    { organization_id: "a", created_at: "2026-11-07T00:00:00Z", occurred_at: "2026-11-03T03:00:00Z", activity_type: "visit", summary: previous.notes, reaction: "interested", proposal_status: "planned", management_updated_on: "2026-11-07" },
  ];
  const [row] = buildSalesOrganizationList([organization], activities);
  assert.equal(row.notes, previous.notes);
  assert.equal(row.proposalStatus, "submitted");
  assert.equal(row.managementUpdatedOn, "2026-11-08");
  assert.ok(status.summary.startsWith(automaticSalesSummaryPrefix));
});

test("timeline omits status-only records and repeated notes for the same visit", () => {
  const { visibleSalesActivities } = load("src/features/admin/sales-contact-state.ts", {});
  const records = [
    { id: "new-note", activity_type: "visit", summary: "견적서 요청", occurred_at: "2026-11-03T03:00:00Z", created_at: "2026-11-09T00:00:00Z" },
    { id: "status-only", activity_type: "visit", summary: "상태 변경 · 제안서 제출: 제출 예정 → 제출 완료", occurred_at: "2026-11-03T03:00:00Z", created_at: "2026-11-08T00:00:00Z" },
    { id: "legacy-duplicate", activity_type: "visit", summary: "1년치프로그램요청", occurred_at: "2026-11-03T03:00:00Z", created_at: "2026-11-07T05:11:00Z" },
    { id: "original", activity_type: "visit", summary: "1년치프로그램요청", occurred_at: "2026-11-03T03:00:00Z", created_at: "2026-11-07T05:00:00Z" },
  ];
  assert.deepEqual(Array.from(visibleSalesActivities(records), (item) => item.id), ["new-note", "original"]);
  assert.deepEqual(Array.from(visibleSalesActivities([
    { ...records[3], id: "later-visit", occurred_at: "2026-11-04T03:00:00Z", created_at: "2026-11-10T00:00:00Z" },
    records[3],
  ]), (item) => item.id), ["later-visit", "original"]);
});

test("a follow-up's selected update date controls the list without changing its visit date", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { buildSalesOrganizationList } = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const organizations = [
    { id: "edited", name: "수정 기관", region: "광주", created_at: "2026-09-01T08:00:00Z", updated_at: "2026-11-01T08:00:00Z" },
    { id: "other", name: "다른 기관", region: "전북", created_at: "2026-10-20T08:00:00Z", updated_at: "2026-10-20T08:00:00Z" },
  ];
  const activities = [{ organization_id: "edited", created_at: "2026-11-01T08:00:00Z",
    management_updated_on: "2026-10-10", occurred_at: "2026-09-15T03:00:00Z",
    activity_type: "visit", summary: "후속 관리", reaction: "reviewing", proposal_status: "submitted" }];
  const rows = buildSalesOrganizationList(organizations, activities);
  assert.equal(rows.map((row) => row.id).join(","), "other,edited");
  assert.equal(rows[1].lastUpdatedAt, "2026-10-10T03:00:00.000Z");
  assert.equal(rows[1].visitDate, "2026-09-15");
  assert.equal(rows[1].proposalStatus, "submitted");
});

test("editing an older activity refreshes the institution order without replacing its latest status", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { buildSalesOrganizationList } = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const organizations = [
    { id: "a", name: "가 기관", region: null, updated_at: "2026-10-20T00:00:00Z" },
    { id: "b", name: "나 기관", region: null, updated_at: "2026-11-02T00:00:00Z" },
  ];
  const activities = [
    { organization_id: "a", created_at: "2026-11-01T00:00:00Z", reaction: "reviewing", proposal_status: "submitted", activity_type: "visit" },
    { organization_id: "a", created_at: "2026-10-25T00:00:00Z", edited_at: "2026-11-05T00:00:00Z", reaction: "interested", proposal_status: "planned", activity_type: "visit" },
  ];
  const rows = buildSalesOrganizationList(organizations, activities);
  assert.equal(rows[0].id, "a");
  assert.equal(rows[0].lastUpdatedAt, "2026-11-05T00:00:00Z");
  assert.equal(rows[0].reaction, "reviewing");
  assert.equal(rows[0].proposalStatus, "submitted");
});

test("sales organization filters combine institution type, region aliases, and contact name", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const { salesOrganizationCategory, salesRegionGroup, filterSalesOrganizationList } = load(
    "src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp },
  );
  assert.equal(salesOrganizationCategory("전주시립도서관"), "library");
  assert.equal(salesOrganizationCategory("순천대학교 대학일자리센터"), "university");
  assert.equal(salesOrganizationCategory("광주청소년문화의집"), "youth");
  assert.equal(salesOrganizationCategory("강진군청 교육지원과"), "municipal");
  assert.equal(salesOrganizationCategory("화순교육지원청"), "education");
  assert.equal(salesOrganizationCategory("문화재단"), "other");
  assert.equal(salesRegionGroup("전주"), "전북");
  assert.equal(salesRegionGroup("경기도 광주시"), "경기");
  assert.equal(salesRegionGroup("", "서울특별시교육청"), "서울");
  const rows = [
    { id: "a", name: "전주시립도서관", contactRegion: "전주" },
    { id: "b", name: "광주서구도서관", contactRegion: "광주" },
    { id: "c", name: "전북대학교", contactRegion: "전북" },
  ];
  const contacts = { a: ["이예린"], b: ["김지수"], c: ["이정민"] };
  const matches = filterSalesOrganizationList(rows, contacts, {
    query: "도서관", category: "library", region: "전북", contact: "예린",
  });
  assert.equal(matches.map((row) => row.id).join(","), "a");
  assert.equal(filterSalesOrganizationList(rows, contacts, {
    query: "", category: "", region: "", contact: "이",
  }).map((row) => row.id).join(","), "a,c");
});

test("sales organization pages keep the filtered order and clamp invalid page numbers", () => {
  const { paginateSalesOrganizations } = load("src/features/admin/sales-organization-list.ts", {
    "./sales-follow-up": load("src/features/admin/sales-follow-up.ts", {}),
  });
  const rows = Array.from({ length: 57 }, (_, index) => index + 1);
  assert.deepEqual(Array.from(paginateSalesOrganizations(rows, "2").rows), Array.from({ length: 25 }, (_, index) => index + 26));
  assert.deepEqual(Array.from(paginateSalesOrganizations(rows, "3").rows), [51, 52, 53, 54, 55, 56, 57]);
  assert.equal(paginateSalesOrganizations(rows, "999").page, 3);
  assert.equal(paginateSalesOrganizations(rows, "nope").page, 1);
  assert.equal(paginateSalesOrganizations([], "2").pageCount, 1);
});

test("sales export uses the visible institutions and selected column order in a valid xlsx", async () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const salesList = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const salesExport = load("src/features/admin/sales-export.ts", {
    "./sales-organization-list": salesList, "./sales-follow-up": followUp,
  });
  const organizations = [
    { id: "a", name: "전주시립도서관", contactRegion: "전주", lastUpdatedAt: "2026-11-01T03:00:00Z", visitDate: "2026-10-16", proposalStatus: "submitted", reaction: null, contactMethod: "visit", notes: "상담" },
    { id: "b", name: "광주대학교", contactRegion: "광주", lastUpdatedAt: "2026-10-20T03:00:00Z", visitDate: null, proposalStatus: null, reaction: null, contactMethod: "visit", notes: "" },
  ];
  const contacts = [
    { organization_id: "a", name: "이예린", phone: null, mobile: "010-1111-2222", email: "a@example.com" },
    { organization_id: "a", name: "김지수", phone: "063-111-2222", mobile: null, email: null },
  ];
  const columns = ["organization", "contactNames", "mobile", "updatedDate"];
  const rows = salesExport.buildSalesExportRows(organizations, contacts, {
    query: "도서관", category: "library", region: "전북", contact: "예린",
  }, columns);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], "전주시립도서관");
  assert.equal(rows[0][1], "이예린\n김지수");
  assert.equal(rows[0][2], "010-1111-2222\n");
  assert.equal(rows[0][3].toISOString(), "2026-11-01T00:00:00.000Z");

  const ExcelJS = (await import("exceljs")).default;
  const { createSalesExportWorkbook } = load("src/server/sales-export-workbook.ts", {
    "server-only": {}, "exceljs": { default: ExcelJS, __esModule: true }, "@/features/admin/sales-export": salesExport,
  });
  const buffer = await createSalesExportWorkbook(columns, rows);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet("기관 목록");
  assert.equal(sheet.getCell("A1").value, "기관명");
  assert.equal(sheet.getCell("B1").value, "담당자 이름");
  assert.equal(sheet.getCell("B2").value, "이예린\n김지수");
  assert.equal(sheet.getCell("D2").numFmt, "yyyy-mm-dd");
  assert.equal(sheet.rowCount, 2);
});

test("sales Excel round trip changes only selected cells and detects a concurrent contact edit", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const crypto = await import("node:crypto");
  const columns = [["organization", "기관명"], ["contactNames", "담당자 이름"], ["phone", "일반전화"], ["email", "이메일"], ["notes", "특이사항 · 상담 내용"]];
  const exportModule = load("src/server/sales-export-workbook.ts", {
    "server-only": {}, "exceljs": { default: ExcelJS, __esModule: true },
    "@/features/admin/sales-export": { salesExportColumns: columns },
  });
  const owner = "11111111-1111-4111-8111-111111111111";
  const organization = "22222222-2222-4222-8222-222222222222";
  const contact = "33333333-3333-4333-8333-333333333333";
  const original = await exportModule.createSalesExportWorkbook(["organization", "email", "notes"],
    [["기관 A", "old@example.com", "기존 상담"]], [{ organizationId: organization, ownerId: owner, contactIds: [contact] }]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(original);
  const sheet = workbook.getWorksheet("기관 목록");
  sheet.getCell("B2").value = "new@example.com";
  sheet.getCell("C2").value = "기존 상담\n추가 상담";
  const edited = Buffer.from(await workbook.xlsx.writeBuffer());
  const importer = load("src/server/sales-import.ts", {
    "server-only": {}, "node:crypto": crypto, "exceljs": { default: ExcelJS, __esModule: true },
    "@/features/admin/sales-export": { salesExportColumns: columns },
  });
  const parsed = await importer.parseSalesImport(edited);
  assert.equal(parsed.rows[0].organizationId, organization);
  const live = { ownerId: owner, name: "기관 A", updatedAt: "2026-12-03T00:00:00Z", activityAt: null,
    values: { organization: "기관 A", email: "old@example.com", notes: "기존 상담" },
    contacts: [{ id: contact, name: "담당자", phone: "", mobile: "", email: "old@example.com" }] };
  const compared = importer.compareSalesImport(parsed.rows, new Map([[organization, live]]), owner);
  assert.equal(compared.issues.length, 0);
  assert.equal(compared.plans.length, 1);
  assert.equal(compared.plans[0].note, "추가 상담");
  assert.deepEqual(Object.keys(compared.plans[0].contacts[0].changes), ["email"]);
  live.contacts[0].email = "web@example.com";
  const stale = importer.compareSalesImport(parsed.rows, new Map([[organization, live]]), owner);
  assert.equal(stale.issues.length, 1);
  assert.equal(stale.plans.length, 0);

  live.contacts[0].email = "old@example.com";
  const withNames = await exportModule.createSalesExportWorkbook(["organization", "contactNames", "email"],
    [["기관 A", "담당자", "old@example.com"]], [{ organizationId: organization, ownerId: owner, contactIds: [contact] }]);
  const addBook = new ExcelJS.Workbook();
  await addBook.xlsx.load(withNames);
  addBook.getWorksheet("기관 목록").getCell("B2").value = "담당자\n새 담당자";
  addBook.getWorksheet("기관 목록").getCell("C2").value = "old@example.com\nsecond@example.com";
  const added = await importer.parseSalesImport(Buffer.from(await addBook.xlsx.writeBuffer()));
  const addLive = { ...live, values: { organization: "기관 A", contactNames: "담당자", email: "old@example.com" } };
  const comparedAdd = importer.compareSalesImport(added.rows, new Map([[organization, addLive]]), owner);
  assert.equal(comparedAdd.issues.length, 0);
  assert.equal(comparedAdd.plans[0].contacts.filter((item) => item.id === null).length, 1);
  assert.equal(comparedAdd.plans[0].contacts.find((item) => item.id === null).changes.name, "새 담당자");

  const secondContact = "44444444-4444-4444-8444-444444444444";
  const many = await exportModule.createSalesExportWorkbook(["organization", "contactNames", "phone"],
    [["기관 A", "담당자\n다른 담당자", "02-1111-2222\n"]],
    [{ organizationId: organization, ownerId: owner, contactIds: [contact, secondContact] }]);
  const parsedMany = await importer.parseSalesImport(Buffer.from(many));
  const manyLive = { ...live,
    values: { organization: "기관 A", contactNames: "담당자\n다른 담당자", phone: "02-1111-2222\n" },
    contacts: [{ id: contact, name: "담당자", phone: "02-1111-2222", mobile: "", email: "old@example.com" },
      { id: secondContact, name: "다른 담당자", phone: "", mobile: "", email: "" }] };
  const unchangedMany = importer.compareSalesImport(parsedMany.rows, new Map([[organization, manyLive]]), owner);
  assert.equal(unchangedMany.issues.length, 0);
  assert.equal(unchangedMany.unchanged, 1);
});

test("legacy sales sheet matches only a unique institution in the signed-in workspace", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const crypto = await import("node:crypto");
  const columns = [["organization", "기관명"], ["updatedDate", "최근 업데이트"], ["phone", "일반전화"], ["email", "이메일"]];
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("김경희");
  sheet.addRow(columns.map(([, label]) => label));
  sheet.addRow(["기관 A", new Date("2026-11-01T00:00:00Z"), "02-9999-0000"]);
  sheet.addRow(["기관 B", "", ""]);
  sheet.getCell("D2").value = { text: "contact@example.com", hyperlink: "mailto:contact@example.com" };
  const importer = load("src/server/sales-import.ts", {
    "server-only": {}, "node:crypto": crypto, "exceljs": { default: ExcelJS, __esModule: true },
    "@/features/admin/sales-export": { salesExportColumns: columns },
  });
  const parsed = await importer.parseSalesImport(Buffer.from(await book.xlsx.writeBuffer()));
  assert.equal(parsed.legacy, true);
  const owner = "11111111-1111-4111-8111-111111111111";
  const organization = "22222222-2222-4222-8222-222222222222";
  const contact = "33333333-3333-4333-8333-333333333333";
  const live = { ownerId: owner, name: "기관 A", updatedAt: "2026-12-03T00:00:00Z", activityAt: null,
    values: { organization: "기관 A", updatedDate: "2026-12-03", phone: "02-1111-2222", email: "" },
    contacts: [{ id: contact, name: "담당자", phone: "02-1111-2222", mobile: "", email: "" }] };
  const matched = importer.matchLegacySalesImport(parsed.rows, new Map([[organization, live]]), owner);
  assert.equal(matched.issues.length, 1);
  assert.equal(matched.matched.length, 1);
  assert.equal(matched.matched[0].columns.includes("updatedDate"), false);
  const compared = importer.compareSalesImport(matched.matched, new Map([[organization, live]]), owner);
  assert.equal(compared.issues.length, 0);
  assert.equal(compared.plans[0].contacts[0].changes.phone, "02-9999-0000");
  assert.equal(compared.plans[0].contacts[0].changes.email, "contact@example.com");
  const ambiguous = importer.matchLegacySalesImport(parsed.rows, new Map([[organization, live], ["other", { ...live }]]), owner);
  assert.equal(ambiguous.matched.length, 0);
  assert.equal(ambiguous.issues.length, 2);
  sheet.getCell("C3").value = { formula: "1+1", result: 2 };
  await assert.rejects(importer.parseSalesImport(Buffer.from(await book.xlsx.writeBuffer())), /C3 셀/);
});

test("sales import applies valid rows only after explicitly acknowledging skipped issues", async () => {
  const owner = "11111111-1111-4111-8111-111111111111";
  const organization = "22222222-2222-4222-8222-222222222222";
  const calls = [];
  const route = load("src/app/admin/sales/import/route.ts", {
    "node:crypto": crypto,
    "@/server/admin-auth": { requireSalesStaff: async () => ({ user: { id: owner }, supabase: {
      schema: () => ({ rpc: async (_name, args) => { calls.push(args); return { data: 1, error: null }; } }),
    } }) },
    "@/server/sales-organization-data": { loadSalesOrganizationData: async () => ({ rows: [{
      id: organization, name: "기관 A", created_by: owner, updated_at: "2026-12-06T00:00:00Z",
      proposalStatus: null, reaction: null, contactMethod: "visit", visitDate: null, contactRegion: "",
    }], contacts: [], activities: [], loadError: false }) },
    "@/features/admin/sales-export": { salesExportColumns: [["region", "지역"]], buildSalesExportRows: () => [[""]] },
    "@/server/sales-import": {
      parseSalesImport: async () => ({ rows: [{ columns: ["region"] }], digest: "a".repeat(64), legacy: false }),
      compareSalesImport: () => ({ plans: [{ row: 2, organization: "기관 A", organizationId: organization,
        changes: [{ field: "region", before: "", after: "광주" }], note: "", contacts: [],
        expectedUpdatedAt: "2026-12-06T00:00:00Z", expectedActivityAt: null }],
      issues: [{ row: 3, message: "기관을 찾지 못했습니다." }], unchanged: 0 }),
    },
    "@/features/admin/sales-follow-up": { koreaDateKey: () => "2026-12-06" },
  });
  const request = (mode, fingerprint, skipIssues) => {
    const form = new FormData();
    form.set("mode", mode); form.set("file", new File(["PK12"], "sales.xlsx"));
    if (fingerprint) form.set("fingerprint", fingerprint);
    if (skipIssues) form.set("skipIssues", "yes");
    return new Request("https://example.com/admin/sales/import", { method: "POST", body: form });
  };
  const preview = await (await route.POST(request("preview"))).json();
  assert.equal(preview.changed, 1);
  assert.equal(preview.issueCount, 1);
  assert.equal((await route.POST(request("apply", preview.fingerprint))).status, 400);
  assert.equal(calls.length, 0);
  const result = await (await route.POST(request("apply", preview.fingerprint, true))).json();
  assert.equal(result.changed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p_rows.length, 1);
  assert.equal(calls[0].p_rows[0].organizationId, organization);
});

test("sales export endpoint checks admin access and rejects unlisted columns before reading contacts", async () => {
  let reads = 0;
  let auth = 0;
  const route = load("src/app/admin/sales/export/route.ts", {
    "@/server/admin-auth": { requireAdmin: async () => { auth++; return { supabase: {} }; } },
    "@/server/sales-organization-data": { loadSalesOrganizationData: async () => { reads++; return { rows: [], contacts: [], loadError: false }; } },
    "@/server/sales-export-workbook": { createSalesExportWorkbook: async () => Buffer.from("xlsx") },
    "@/features/admin/sales-export": { salesExportColumns: [["organization", "기관명"]], buildSalesExportRows: () => [] },
    "@/features/admin/sales-organization-list": { organizationCategoryOptions: [], salesRegionOptions: [] },
    "@/features/admin/sales-follow-up": { koreaDateKey: () => "2026-11-01" },
  });
  const request = new Request("https://example.com/admin/sales/export", {
    method: "POST", body: JSON.stringify({ columns: ["email"], filters: { query: "", category: "", region: "", contact: "" } }),
  });
  const response = await route.POST(request);
  assert.equal(response.status, 400);
  assert.equal(auth, 1);
  assert.equal(reads, 0);
});

test("manager sales export includes only the chosen manager's organizations and contacts", async () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const salesList = load("src/features/admin/sales-organization-list.ts", { "./sales-follow-up": followUp });
  const salesExport = load("src/features/admin/sales-export.ts", {
    "./sales-organization-list": salesList, "./sales-follow-up": followUp,
  });
  const managerId = "22222222-2222-4222-8222-222222222222";
  const organizations = [
    { id: "mine", workspace_id: "mine-workspace", name: "내 기관", contactRegion: "광주", lastUpdatedAt: "2026-11-07T00:00:00Z", visitDate: null, proposalStatus: null, reaction: null, contactMethod: "visit", notes: "" },
    { id: "other", workspace_id: "other-workspace", name: "다른 강사 기관", contactRegion: "서울", lastUpdatedAt: "2026-11-07T00:00:00Z", visitDate: null, proposalStatus: null, reaction: null, contactMethod: "visit", notes: "" },
  ];
  const contacts = [
    { organization_id: "mine", name: "내 담당자", phone: null, mobile: null, email: "mine@example.com" },
    { organization_id: "other", name: "다른 담당자", phone: null, mobile: null, email: "other@example.com" },
  ];
  let exportedRows;
  let authChecks = 0;
  const route = load("src/app/admin/members/sales-export/route.ts", {
    "@/server/admin-auth": { requireAdmin: async () => { authChecks++; return { supabase: { schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "mine-workspace" }, error: null }) }) }) }) }) } }; } },
    "../../../../../lib/supabase/service": { createServiceClient: () => ({ auth: { admin: { getUserById: async () => ({ data: { user: { app_metadata: { role: "instructor" } } }, error: null }) } } }) },
    "@/server/sales-organization-data": { loadSalesOrganizationData: async () => ({ rows: organizations, contacts, loadError: false }) },
    "@/server/sales-export-workbook": { createSalesExportWorkbook: async (_columns, rows) => { exportedRows = rows; return Buffer.from("xlsx"); } },
    "@/features/admin/sales-export": salesExport,
    "@/features/admin/sales-follow-up": followUp,
  });
  const response = await route.POST(new Request("https://example.com/admin/members/sales-export", {
    method: "POST", body: JSON.stringify({ managerId, columns: ["organization", "contactNames", "email"] }),
  }));
  assert.equal(response.status, 200);
  assert.equal(authChecks, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(exportedRows)), [["내 기관", "내 담당자", "mine@example.com"]]);
  assert.match(response.headers.get("Content-Disposition"), /sales-manager-22222222-/);
  const invalid = await route.POST(new Request("https://example.com/admin/members/sales-export", {
    method: "POST", body: JSON.stringify({ managerId, columns: ["organization", "organization"] }),
  }));
  assert.equal(invalid.status, 400);
});

test("school import reads the supplied workbook and preserves existing assignments while comparing source data", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const JSZip = (await import("jszip")).default;
  const importer = load("src/server/school-import.ts", {
    "server-only": {}, "node:crypto": crypto, "exceljs": { default: ExcelJS, __esModule: true },
    "jszip": { default: JSZip, __esModule: true },
  });
  const source = readFileSync(new URL("../imports/school-management/담당_학교목록.xlsx", import.meta.url));
  const parsed = await importer.parseSchoolWorkbook(source);
  assert.equal(parsed.rows.length, 1003);
  assert.equal(parsed.issues.length, 0);
  const first = parsed.rows[0];
  assert.equal(first.education_office_code, "F10");
  assert.equal(first.school_code, "7402252");
  const existing = [{ ...first, id: "existing-id", assigned_to: "manager-id", notes: "상담 기록" }];
  const same = importer.compareSchoolImport([first], existing);
  assert.equal(same.unchanged, 1);
  const changed = importer.compareSchoolImport([{ ...first, phone: "062-000-0000" }], existing);
  assert.equal(changed.changed.length, 1);
  assert.equal(changed.changed[0].phone, "062-000-0000");
  assert.equal("assigned_to" in changed.changed[0], false);
  const added = importer.compareSchoolImport([{ ...first, school_code: "new-code", name: "새 학교" }], existing);
  assert.equal(added.added.length, 1);
  const conflict = importer.compareSchoolImport([{ ...first, school_code: "new-code" }], existing);
  assert.equal(conflict.issues.length, 1);
  assert.notEqual(importer.importFingerprint(parsed.digest, existing), importer.importFingerprint(parsed.digest, [{ ...first, phone: "changed", id: "existing-id" }]));
});

test("school upload previews changes before one scoped upsert without replacing assignments", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const JSZip = (await import("jszip")).default;
  const importer = load("src/server/school-import.ts", {
    "server-only": {}, "node:crypto": crypto, "exceljs": { default: ExcelJS, __esModule: true },
    "jszip": { default: JSZip, __esModule: true },
  });
  const source = readFileSync(new URL("../imports/school-management/담당_학교목록.xlsx", import.meta.url));
  const first = (await importer.parseSchoolWorkbook(source)).rows[0];
  const existing = [{ ...first, id: "existing-id", assigned_to: "manager-id", notes: "기존 상담" }];
  let writes = [];
  let authChecks = 0;
  const service = { schema: () => ({ from: (table) => {
    assert.equal(table, "schools");
    return {
      select: () => ({ order: () => ({ range: async () => ({ data: existing, error: null }) }) }),
      upsert: async (rows, options) => { writes = rows; assert.equal(options.onConflict, "education_office_code,school_code,level"); return { error: null }; },
    };
  } }) };
  const route = load("src/app/admin/schools/import/route.ts", {
    "@/server/admin-auth": { requireAdmin: async () => { authChecks++; } },
    "../../../../../lib/supabase/service": { createServiceClient: () => service },
    "@/server/school-import": importer,
  });
  const request = (mode, fingerprint = "") => {
    const form = new FormData();
    form.set("file", new File([source], "담당_학교목록.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    form.set("mode", mode);
    if (fingerprint) form.set("fingerprint", fingerprint);
    return new Request("https://example.com/admin/schools/import", { method: "POST", body: form });
  };
  const previewResponse = await route.POST(request("preview"));
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.added, 1002);
  assert.equal(preview.changed, 0);
  assert.equal(preview.unchanged, 1);
  assert.equal(writes.length, 0);
  assert.equal((await route.POST(request("apply", "stale"))).status, 409);
  const result = await route.POST(request("apply", preview.fingerprint));
  assert.equal(result.status, 200);
  assert.equal(writes.length, 1002);
  assert.equal(writes.some((row) => "assigned_to" in row || "notes" in row), false);
  assert.equal(authChecks, 3);
});

test("manager school export keeps selected columns and includes only assigned schools' active history", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const labels = load("src/features/admin/school-contact-labels.ts", {});
  const schoolExport = load("src/features/admin/school-export.ts", { "./school-contact-labels": labels });
  const schoolFilters = load("src/features/admin/school-filters.ts", {});
  const directory = load("src/features/admin/school-directory-export.ts", {
    "./school-export": schoolExport, "./school-filters": schoolFilters,
  });
  const { createSchoolExportWorkbook } = load("src/server/school-export-workbook.ts", {
    "server-only": {}, "exceljs": { default: ExcelJS, __esModule: true },
    "@/features/admin/school-export": { ...schoolExport,
      buildSchoolActivityRows: (...args) => schoolExport.buildSchoolActivityRows(...args).map((row) => Array.from(row)),
    },
    "@/features/admin/school-directory-export": directory,
  });
  const managerId = "22222222-2222-4222-8222-222222222222";
  const schoolId = "33333333-3333-4333-8333-333333333333";
  const schools = [{ id: schoolId, name: "장성고등학교", province: "전라남도", district: "장성군", level: "고등학교",
    phone: "061-123-4567", contact_name: "김선생", contact_phone: "010-1234-5678", contact_email: "school@example.com",
    contact_date: "2026-11-10", management_updated_on: "2026-11-12", contact_method: "call",
    proposal_status: "submitted", reaction: "interested", notes: "상담 내용", source_loaded_on: null, assigned_at: null }];
  const activities = [{ id: "a", school_id: schoolId, contact_date: "2026-11-10", update_date: "2026-11-12",
    contact_name: "김선생", contact_phone: "010-1234-5678", contact_email: "school@example.com",
    contact_method: "call", proposal_status: "submitted", reaction: "interested", new_note: "상담 내용",
    created_at: "2026-11-12T03:00:00Z", edited_at: null }];
  const workbookBuffer = await createSchoolExportWorkbook(["name", "contactPhone", "contactDate", "activityCount"], schools, activities, true);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(workbookBuffer);
  assert.equal(workbook.getWorksheet("학교 목록").getCell("B1").value, "담당자 전화번호");
  assert.equal(workbook.getWorksheet("학교 목록").getCell("B2").value, "010-1234-5678");
  assert.equal(workbook.getWorksheet("학교 목록").getCell("C2").numFmt, "yyyy-mm-dd");
  assert.equal(workbook.getWorksheet("학교 목록").getCell("D2").value, 1);
  assert.equal(workbook.getWorksheet("활동 기록").getCell("K2").value, "상담 내용");
  const withoutHistory = new ExcelJS.Workbook();
  await withoutHistory.xlsx.load(await createSchoolExportWorkbook(["name"], schools, [], false));
  assert.equal(withoutHistory.getWorksheet("활동 기록"), undefined);

  const seen = [];
  let exportArgs;
  const route = load("src/app/admin/members/school-export/route.ts", {
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({ from(table) {
      if (table === "schools") return { select: () => ({ eq(key, value) {
        seen.push([key, value]);
        return { order: () => ({ range: async () => ({ data: schools, error: null }) }) };
      } }) };
      if (table === "school_contact_history") return { select: () => ({ in(key, values) {
        seen.push([key, values]);
        return { is: () => ({ order: () => ({ order: () => ({ range: async () => ({ data: activities, error: null }) }) }) }) };
      } }) };
      throw new Error("Unexpected table");
    } }) } }) },
    "../../../../../lib/supabase/service": { createServiceClient: () => ({ auth: { admin: { getUserById: async () => ({ data: { user: { app_metadata: { role: "instructor" } } }, error: null }) } } }) },
    "@/features/admin/school-export": schoolExport,
    "@/server/school-export-workbook": { createSchoolExportWorkbook: async (...args) => { exportArgs = args; return Buffer.from("xlsx"); } },
    "@/features/admin/sales-follow-up": { koreaDateKey: () => "2026-11-15" },
  });
  const response = await route.POST(new Request("https://example.com/admin/members/school-export", {
    method: "POST", body: JSON.stringify({ managerId, columns: ["name", "contactPhone"], includeHistory: true }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [["assigned_to", managerId], ["school_id", [schoolId]]]);
  assert.equal(exportArgs[1].length, 1);
  assert.equal(exportArgs[2].length, 1);
  const invalid = await route.POST(new Request("https://example.com/admin/members/school-export", {
    method: "POST", body: JSON.stringify({ managerId, columns: ["name", "name"], includeHistory: true }),
  }));
  assert.equal(invalid.status, 400);
});

test("school directory export creates selected category sheets with selected fields", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const labels = load("src/features/admin/school-contact-labels.ts", {});
  const schoolExport = load("src/features/admin/school-export.ts", { "./school-contact-labels": labels });
  const schoolFilters = load("src/features/admin/school-filters.ts", {});
  const directory = load("src/features/admin/school-directory-export.ts", {
    "./school-export": schoolExport, "./school-filters": schoolFilters,
  });
  const { createSchoolDirectoryWorkbook } = load("src/server/school-export-workbook.ts", {
    "server-only": {}, "exceljs": { default: ExcelJS, __esModule: true },
    "@/features/admin/school-export": schoolExport,
    "@/features/admin/school-directory-export": directory,
  });
  const base = { name: "가학교", province: "전라남도", district: "나주시", level: "초등학교",
    phone: "061-123-4567", contact_name: "김선생", contact_phone: "010-1234-5678",
    contact_email: "school@example.com", contact_date: "2026-11-10", management_updated_on: "2026-11-12",
    contact_method: "call", proposal_status: "submitted", reaction: "interested", notes: "상담",
    source_loaded_on: null, assigned_at: null, assigned_to: "manager", last_activity_at: "2026-11-12T03:00:00Z",
    additional_proposal_at: null, excluded_at: null };
  const schools = [
    { ...base, id: "active", name: "진행 학교" },
    { ...base, id: "additional", name: "라온초등학교", additional_proposal_at: "2026-11-16T03:00:00Z" },
    { ...base, id: "excluded", name: "제외 학교", excluded_at: "2026-11-16T04:00:00Z" },
  ];
  const sections = directory.schoolDirectorySheets.map(([view, name]) => ({
    view, name, schools: directory.schoolsForDirectorySheet(schools, view),
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(sections.map((section) => Array.from(section.schools, (school) => school.id)))),
    [["active"], ["active"], ["additional"], ["excluded"]]);
  const columns = ["name", "contactPhone", "assignedManager", "lastActivityAt", "activityCount"];
  const buffer = await createSchoolDirectoryWorkbook(columns, sections,
    new Map([["active", 2], ["additional", 1]]), new Map([["manager", "이주현"]]));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["전체학교", "진행중", "추가제안", "제외학교"]);
  assert.equal(workbook.getWorksheet("추가제안").getCell("A2").value, "라온초등학교");
  assert.equal(workbook.getWorksheet("추가제안").getCell("B2").value, "010-1234-5678");
  assert.equal(workbook.getWorksheet("추가제안").getCell("C2").value, "이주현");
  assert.equal(workbook.getWorksheet("추가제안").getCell("D2").numFmt, "yyyy-mm-dd hh:mm");
  assert.equal(workbook.getWorksheet("추가제안").getCell("E2").value, 1);
  assert.equal(workbook.getWorksheet("전체학교").getCell("A2").value, "진행 학교");
});

test("school directory export validates selections and scopes managers to assigned schools", async () => {
  const schoolFilters = load("src/features/admin/school-filters.ts", {});
  const schoolExport = load("src/features/admin/school-export.ts", {
    "./school-contact-labels": load("src/features/admin/school-contact-labels.ts", {}),
  });
  const directory = load("src/features/admin/school-directory-export.ts", {
    "./school-export": schoolExport, "./school-filters": schoolFilters,
  });
  const managerId = "22222222-2222-4222-8222-222222222222";
  const seen = [];
  let output;
  const rows = [{ id: "school", name: "배정 학교", province: "전라남도", district: "나주시", level: "초등학교",
    phone: "061-123-4567", assigned_to: managerId, excluded_at: null, additional_proposal_at: null, last_activity_at: null }];
  const query = { order() { return this; }, range() { return this; }, eq(key, value) { seen.push([key, value]); return this; },
    then(resolve) { return Promise.resolve({ data: rows, error: null }).then(resolve); } };
  const route = load("src/app/admin/schools/export/route.ts", {
    "@/server/admin-auth": { requireSalesStaff: async () => ({ user: { id: managerId, user_metadata: {}, email: "manager@example.com" },
      supabase: { schema: () => ({ from: () => ({ select: () => query }) }) } }) },
    "../../../../../lib/supabase/service": { createServiceClient() { throw new Error("service client not needed"); } },
    "../../../../../lib/supabase/admin-role": { isAdmin: () => false },
    "@/features/admin/school-directory-export": directory,
    "@/server/school-export-workbook": { createSchoolDirectoryWorkbook: async (...args) => { output = args; return Buffer.from("xlsx"); } },
    "@/features/admin/sales-follow-up": { koreaDateKey: () => "2026-11-16" },
  });
  const request = (payload) => new Request("https://example.com/admin/schools/export", {
    method: "POST", body: JSON.stringify(payload),
  });
  assert.equal((await route.POST(request({ sheets: ["all", "all"], columns: ["name"] }))).status, 400);
  assert.equal((await route.POST(request({ sheets: ["all"], columns: ["name", "unknown"] }))).status, 400);
  const result = await route.POST(request({ sheets: ["all", "excluded"], columns: ["name"] }));
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [["assigned_to", managerId]]);
  assert.equal(output[1][0].schools.length, 1);
  assert.equal(output[1][1].schools.length, 0);
});

test("dashboard counts only reservations whose interview time has not passed in Korea", () => {
  const { getUpcomingReservationStats } = load("src/features/admin/reservation-stats.ts", {});
  const now = new Date("2026-10-18T10:00:00+09:00");
  const rows = [
    { interview_date: "2026-10-17", interview_time: "16:00", status: "cancelled" },
    { interview_date: "2026-10-18", interview_time: "09:30", status: "confirmed" },
    { interview_date: "2026-10-18", interview_time: "10:00", status: "confirmed" },
    { interview_date: "2026-10-19", interview_time: "11:00", status: "cancelled" },
  ];
  assert.deepEqual({ ...getUpcomingReservationStats(rows, now) }, { total: 2, confirmed: 1, cancelled: 1, hired: 0 });
  assert.deepEqual({ ...getUpcomingReservationStats([{ interview_date: "2026-10-18", interview_time: "10:00", status: "confirmed", hired_at: "2026-10-18T09:00:00+09:00" }], now) }, { total: 1, confirmed: 0, cancelled: 0, hired: 1 });
});

test("business card OCR suggests an organization type and extracts contact details", () => {
  const card = load("src/features/admin/sales-card-ocr.ts", {});
  const fields = card.guessSalesCardFields("한빛대학교\n김민수\n입학처 팀장\n010-1234-5678\nminsu@example.com");
  assert.equal(fields.organization, "한빛대학교");
  assert.equal(fields.name, "김민수");
  assert.equal(fields.phone, "");
  assert.equal(fields.mobile, "010-1234-5678");
  assert.equal(fields.email, "minsu@example.com");
  assert.equal(card.classifySalesCard(fields.organization), "school");
  assert.equal(card.classifySalesCard("미래연구소"), "institution");
  assert.equal(card.classifySalesCard("가나다상사"), "other");
});

test("business card fields ignore slogans, prefer mobile numbers, and keep uncertain names empty", () => {
  const card = load("src/features/admin/sales-card-ocr.ts", {});
  const fields = card.guessSalesCardFields("63) 소통·연결·창조의 새 강진.\n강진군 4차산업혁명활용추진단\nT. 061 430 5941\nM. 010 2948 7147\nE-mail: poorun@korea.kr", "정 은 지 | 디지털혁신팀장");
  assert.equal(fields.organization, "강진군 4차산업혁명활용추진단");
  assert.equal(fields.name, "정은지");
  assert.equal(fields.phone, "061 430 5941");
  assert.equal(fields.mobile, "010 2948 7147");
  assert.equal(fields.title, "팀장");
  assert.equal(card.classifySalesCard(fields.organization), "institution");

  const noisy = card.guessSalesCardFields("> TAE JIN croup\nCRIA ERS RAE HAs aor\n010.6690.0998\nktylove0998@hanmail.net");
  assert.equal(noisy.organization, "");
  assert.equal(noisy.name, "");
  assert.equal(noisy.mobile, "010.6690.0998");
  assert.equal(noisy.email, "ktylove0998@hanmail.net");

  const council = card.guessSalesCardFields("69) 전남광주통합특별시의회 4 TH\n미래산업위원회 위원장 이 귀 순\n010-4484-5255");
  assert.equal(council.organization, "전남광주통합특별시의회");
  assert.equal(council.name, "이귀순");
  assert.equal(council.title, "위원장");
  assert.equal(card.classifySalesCard(council.organization), "institution");
});

test("business card OCR separates Tel and Mobile and never assigns Fax", () => {
  const card = load("src/features/admin/sales-card-ocr.ts", {});
  const fields = card.guessSalesCardFields("TAEJIN GROUP\nT. 062 531 6212 F. 062 955 1657 M. 010 6690 0998\nE-mail: contact@example.com");
  assert.equal(fields.phone, "062 531 6212");
  assert.equal(fields.mobile, "010 6690 0998");
  const mobileOnly = card.guessSalesCardFields("H.P 010-4484-5255\nFax 061-430-5949");
  assert.equal(mobileOnly.phone, "");
  assert.equal(mobileOnly.mobile, "010-4484-5255");
  const phoneOnly = card.guessSalesCardFields("Tel: 070-7123-9057\nF. 062-955-1657");
  assert.equal(phoneOnly.phone, "070-7123-9057");
  assert.equal(phoneOnly.mobile, "");
});

test("business card OCR does not mistake organizations, departments or slogans for names", () => {
  const card = load("src/features/admin/sales-card-ocr.ts", {});
  for (const falseName of ["사업혁명", "위원회", "공식인증", "바밋배반"]) {
    assert.equal(card.guessSalesCardFields(`전남광주통합특별시의회\n${falseName}\n010-4484-5255`).name, "");
  }
  assert.equal(card.guessSalesCardFields("(주)와이즈교육\n김경희 | 국장").organization, "(주)와이즈교육");
  assert.equal(card.guessSalesCardFields("(주)와이즈교육\n김경희 | 국장").name, "김경희");
});

test("selected business card areas override conservative full-card guesses", () => {
  const card = load("src/features/admin/sales-card-ocr.ts", {});
  assert.equal(card.extractSelectedCardField("기관명: 문화정보도서관", "organization"), "문화정보도서관");
  assert.equal(card.extractSelectedCardField("문화정보도서관   이 윤 영", "name"), "이윤영");
  assert.equal(card.extractSelectedCardField("담당자: 라온", "name"), "라온");
});

test("business card recognition uses only the browser OCR worker", async () => {
  let recognized = 0;
  let terminated = 0;
  const { recognizeBusinessCard } = load("src/features/admin/recognize-business-card.ts", {
    "@/features/admin/sales-card-ocr": { guessSalesCardFields: () => ({ name: "김민수", organization: "한빛대학교" }) },
    "tesseract.js": {
      PSM: { SPARSE_TEXT: "11", SINGLE_BLOCK: "6" },
      async createWorker(language) {
        assert.equal(language, "kor+eng");
        return {
          async setParameters(params) { assert.equal(params.tessedit_pageseg_mode, "11"); },
          async recognize() { recognized += 1; return { data: { text: " 한빛대학교 " } }; },
          async terminate() { terminated += 1; },
        };
      },
    },
  });
  const result = await recognizeBusinessCard({ type: "image/jpeg", size: 1024 });
  assert.equal(result.text, "한빛대학교");
  assert.equal(result.source, "local");
  assert.equal(recognized, 1);
  assert.equal(terminated, 1);
});

test("business card recognition retries the identity area when the first pass misses it", async () => {
  const modes = [];
  let closed = 0;
  let terminated = 0;
  const { recognizeBusinessCard } = load("src/features/admin/recognize-business-card.ts", {
    __createImageBitmap: async () => ({ width: 1200, height: 800, close() { closed += 1; } }),
    "@/features/admin/sales-card-ocr": { guessSalesCardFields: () => ({ name: "", organization: "" }) },
    "tesseract.js": {
      PSM: { SPARSE_TEXT: "11", SINGLE_BLOCK: "6" },
      async createWorker() {
        return {
          async setParameters(params) { modes.push(params.tessedit_pageseg_mode); },
          async recognize(_file, options) {
            if (options) {
              assert.equal(options.rectangle.width, 1200);
              assert.equal(options.rectangle.height, 600);
              return { data: { text: "김태영\nTAEJIN GROUP" } };
            }
            return { data: { text: "010-1234-5678" } };
          },
          async terminate() { terminated += 1; },
        };
      },
    },
  });
  const result = await recognizeBusinessCard({ type: "image/jpeg", size: 1024 });
  assert.deepEqual(modes, ["11", "6"]);
  assert.equal(result.identityText, "김태영\nTAEJIN GROUP");
  assert.equal(closed, 1);
  assert.equal(terminated, 1);
});

test("selected name area uses Korean-only single-line OCR", async () => {
  let terminated = 0;
  const { recognizeBusinessCardField } = load("src/features/admin/recognize-business-card.ts", {
    "@/features/admin/sales-card-ocr": { guessSalesCardFields: () => ({}) },
    "tesseract.js": {
      PSM: { SINGLE_LINE: "7" },
      async createWorker(language) {
        assert.equal(language, "kor");
        return {
          async setParameters(params) { assert.equal(params.tessedit_pageseg_mode, "7"); },
          async recognize() { return { data: { text: " 정 은 지 " } }; },
          async terminate() { terminated += 1; },
        };
      },
    },
  });
  assert.equal(await recognizeBusinessCardField({ type: "image/jpeg", size: 1024 }, "name"), "정 은 지");
  assert.equal(terminated, 1);
});

test("Google Vision OCR sends a Korean document request with a server-only key", async () => {
  const previous = process.env.GOOGLE_VISION_API_KEY;
  process.env.GOOGLE_VISION_API_KEY = "test-vision-key";
  try {
    const vision = load("src/server/business-card-vision.ts", { "server-only": {} });
    const image = Buffer.from("ffd8ff1234", "hex");
    assert.equal(vision.isSupportedCardImage(image), true);
    assert.equal(vision.isSupportedCardImage(Buffer.from("not an image")), false);
    const text = await vision.recognizeBusinessCardWithVision(image, async (url, init) => {
      assert.equal(url, "https://vision.googleapis.com/v1/images:annotate");
      assert.equal(init.headers["x-goog-api-key"], "test-vision-key");
      const body = JSON.parse(init.body);
      assert.equal(body.requests[0].features[0].type, "DOCUMENT_TEXT_DETECTION");
      assert.equal(body.requests[0].image.content, image.toString("base64"));
      return { ok: true, json: async () => ({ responses: [{ fullTextAnnotation: { text: "한빛대학교\n김민수" } }] }) };
    });
    assert.equal(text, "한빛대학교\n김민수");
  } finally { if (previous === undefined) delete process.env.GOOGLE_VISION_API_KEY; else process.env.GOOGLE_VISION_API_KEY = previous; }
});

test("business card OCR endpoint requires an admin and removes its temporary image", async () => {
  const previous = process.env.GOOGLE_VISION_API_KEY;
  process.env.GOOGLE_VISION_API_KEY = "test-vision-key";
  const path = "ocr-temp/11111111-1111-1111-1111-111111111111.jpg";
  const removed = [];
  let currentUser = null;
  const supabase = {
    auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
    storage: { from(bucket) {
      assert.equal(bucket, "sales-cards");
      return {
        download: async (requested) => { assert.equal(requested, path); return { data: new Blob([Buffer.from("ffd8ff1234", "hex")]), error: null }; },
        remove: async (paths) => { removed.push(...paths); return { error: null }; },
      };
    } },
  };
  try {
    const route = load("src/app/api/admin/sales/ocr/route.ts", {
      "next/server": { NextResponse },
      "../../../../../../lib/supabase/server": { createClient: async () => supabase },
      "../../../../../../lib/supabase/admin-role": { isAdmin: (user) => user.app_metadata?.role === "admin" },
      "@/server/business-card-vision": {
        CARD_MAX_BYTES: 10 * 1024 * 1024,
        isSupportedCardImage: () => true,
        recognizeBusinessCardWithVision: async () => "한빛대학교",
      },
    });
    const call = () => route.POST(new NextRequest("https://example.com/api/admin/sales/ocr", { method: "POST", body: JSON.stringify({ path }), headers: { "content-type": "application/json" } }));
    assert.equal((await call()).status, 401);
    currentUser = admin;
    const response = await call();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).text, "한빛대학교");
    assert.deepEqual(removed, [path]);
  } finally { if (previous === undefined) delete process.env.GOOGLE_VISION_API_KEY; else process.env.GOOGLE_VISION_API_KEY = previous; }
});

test("new sales lead links the organization, contact and private business card", async () => {
  const organizationId = "12345678-1234-1234-1234-123456789abc";
  const writes = [];
  const supabase = { schema(schema) {
    assert.equal(schema, "scheduler");
    return { rpc: async (name) => { assert.equal(name, "find_sales_organization"); return { data: null, error: null }; }, from(table) { return { insert(row) {
      writes.push({ table, row });
      if (table === "sales_contacts") return { select() { return { async single() { return { data: { id: "contact-id" }, error: null }; } }; } };
      return Promise.resolve({ error: null });
    } }; } };
  } };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/calendar-sync": { scheduleCalendarSync() {} },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin, supabase }) },
  });
  const input = {
    organizationId, name: "한빛대학교", kind: "school",
    contact: { name: "김민수", title: "팀장", phone: "02-123-4567", mobile: "010-1234-5678", email: "minsu@example.com" },
    imagePath: `${organizationId}/11111111-1111-1111-1111-111111111111.jpg`, ocrText: "한빛대학교 김민수",
  };
  assert.equal((await actions.createSalesLead(input)).id, organizationId);
  assert.deepEqual(writes.map(({ table }) => table), ["sales_organizations", "sales_contacts", "sales_business_cards"]);
  assert.equal(writes[1].row.phone, "02-123-4567");
  assert.equal(writes[1].row.mobile, "010-1234-5678");
  assert.equal(writes[2].row.ocr_fields.mobile, "010-1234-5678");
  assert.equal(writes[2].row.contact_id, "contact-id");
  assert.equal(writes[2].row.image_path, input.imagePath);
});

test("mobile card save confirms the inserted database card ID", async () => {
  const organizationId = "12345678-1234-1234-1234-123456789abc";
  const cardId = "33333333-3333-3333-3333-333333333333";
  const writes = [];
  const supabase = { schema() { return {
    rpc: async () => ({ data: null, error: null }),
    from(table) { return { insert(row) {
      writes.push({ table, row });
      if (table === "sales_contacts") return { select() { return { async single() { return { data: { id: "contact-id" }, error: null }; } }; } };
      if (table === "sales_business_cards") return { select() { return { async single() { return { data: { id: cardId }, error: null }; } }; } };
      return Promise.resolve({ error: null });
    } }; },
  }; } };
  const { saveSalesCard } = load("src/server/sales-card-create.ts", {
    "server-only": {}, "next/cache": { revalidatePath() {} },
  });
  const result = await saveSalesCard(supabase, admin, {
    organizationId, name: "한빛대학교", kind: "school",
    contact: { name: "김민수", title: "팀장", phone: "", mobile: "010-1234-5678", email: "" },
    imagePath: `${organizationId}/11111111-1111-1111-1111-111111111111.jpg`, ocrText: "김민수",
  });
  assert.equal(result.error, "");
  assert.equal(result.cardId, cardId);
  assert.deepEqual(writes.map(({ table }) => table), ["sales_organizations", "sales_contacts", "sales_business_cards"]);
});

test("card visit records its contact and summary without clearing an existing next action", async () => {
  const cardId = "11111111-1111-1111-1111-111111111111";
  const organizationId = "22222222-2222-2222-2222-222222222222";
  const contactId = "33333333-3333-3333-3333-333333333333";
  let written;
  const row = (data) => ({ select() { return { eq() { return { maybeSingle: async () => ({ data, error: null }), eq() { return { maybeSingle: async () => ({ data, error: null }) }; } }; } }; } });
  const supabase = { schema() { return {
    from(table) {
      if (table === "sales_business_cards") return row({ organization_id: organizationId });
      if (table === "sales_organizations") return row({ stage: "lead", next_action: "제안 메일 발송", next_action_type: "email", next_action_at: "2026-10-28T09:00:00Z", next_contact_id: contactId });
      if (table === "sales_contacts") return row({ id: contactId });
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (name, args) => { assert.equal(name, "record_sales_activity"); written = args; return { error: null }; },
  }; } };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin, supabase }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const data = new FormData();
  data.set("card_id", cardId);
  data.set("contact_id", contactId);
  data.set("visit_date", "2026-10-20");
  data.set("summary", "교육 대상과 예산을 상담했다.");
  await assert.rejects(actions.recordCardVisit({ error: "" }, data), /REDIRECT:\/admin\/sales\?view=visits&saved=visit/);
  assert.equal(written.p_organization_id, organizationId);
  assert.equal(written.p_contact_id, contactId);
  assert.equal(written.p_activity_type, "visit");
  assert.equal(written.p_summary, "교육 대상과 예산을 상담했다.");
  assert.equal(written.p_stage, "meeting");
  assert.equal(written.p_next_action, "제안 메일 발송");
  assert.equal(written.p_follow_up_round, null);
});

test("card visit popup sends structured details to the visit RPC", async () => {
  let written;
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({ rpc: async (name, args) => {
      assert.equal(name, "record_card_visit_details");
      written = args;
      return { error: null };
    } }) } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("card_id", "11111111-1111-1111-1111-111111111111");
  form.set("contact_id", "33333333-3333-3333-3333-333333333333");
  form.set("visit_date", "2026-10-20");
  form.set("visit_region", "광주 북구");
  form.set("proposal_status", "planned");
  form.set("reaction", "interested");
  form.set("contact_method", "referral");
  form.set("summary", "교육 대상과 예산을 상담했다.");
  const result = await actions.recordCardVisitDetails({ error: "", saved: false }, form);
  assert.equal(result.error, "");
  assert.equal(result.saved, true);
  assert.equal(written.p_visit_region, "광주 북구");
  assert.equal(written.p_contact_method, "referral");
  assert.equal(written.p_proposal_status, "planned");
  form.set("visit_date", "2026-02-30");
  assert.equal((await actions.recordCardVisitDetails({ error: "", saved: false }, form)).saved, false);
});

test("organization follow-up saves edited contact state as a new record", async () => {
  let written;
  const paths = [];
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath(path) { paths.push(path); } }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({ rpc: async (name, args) => {
      assert.equal(name, "record_organization_contact_state");
      written = args;
      return { error: null };
    } }) } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("organization_id", "22222222-2222-2222-2222-222222222222");
  form.set("visit_date", "2026-10-20");
  form.set("visit_region", "광주 북구");
  form.set("proposal_status", "submitted");
  form.set("reaction", "reviewing");
  form.set("contact_method", "call");
  form.set("update_date", "2026-10-29");
  form.set("summary", "담당자가 예산 검토 중");
  const result = await actions.recordOrganizationContactState({ error: "", saved: false }, form);
  assert.equal(result.saved, true);
  assert.equal(written.p_organization_id, "22222222-2222-2222-2222-222222222222");
  assert.equal(written.p_proposal_status, "submitted");
  assert.equal(written.p_reaction, "reviewing");
  assert.equal(written.p_update_date, "2026-10-29");
  assert.ok(paths.includes("/admin/sales"));
  form.set("update_date", "2026-02-30");
  assert.equal((await actions.recordOrganizationContactState({ error: "", saved: false }, form)).saved, false);
});

test("unchanged follow-up does not insert a duplicate, while a status change does", async () => {
  const organizationId = "22222222-2222-2222-2222-222222222222";
  let written = null;
  const organization = { id: organizationId, name: "다함께돌봄센터", region: "광주", updated_at: "2026-11-07T00:00:00Z", next_contact_id: null };
  const activity = { organization_id: organizationId, created_at: "2026-11-07T05:00:00Z", occurred_at: "2026-11-03T03:00:00Z",
    activity_type: "visit", summary: "1년치프로그램요청", reaction: "interested", proposal_status: "planned",
    visit_region: "광주", contact_method: "visit", management_updated_on: "2026-11-07" };
  const db = {
    from(table) {
      if (table === "sales_organizations") return { select() { return { eq() { return { maybeSingle: async () => ({ data: organization, error: null }) }; } }; } };
      if (table === "sales_activities") return { select() { return { eq() { return { order() { return { limit: async () => ({ data: [activity], error: null }) }; } }; } }; } };
      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (name, args) => { assert.equal(name, "record_organization_contact_state"); written = args; return { error: null }; },
  };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => db } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("organization_id", organizationId); form.set("organization_name", organization.name);
  form.set("visit_date", "2026-11-03"); form.set("visit_region", "광주");
  form.set("proposal_status", "planned"); form.set("reaction", "interested");
  form.set("contact_method", "visit"); form.set("update_date", "2026-11-08"); form.set("summary", "");
  const unchanged = await actions.recordOrganizationContactState({ error: "", saved: false }, form);
  assert.equal(unchanged.saved, false);
  assert.match(unchanged.error, /변경된 내용이 없습니다/);
  assert.equal(written, null);
  form.set("proposal_status", "submitted");
  const changed = await actions.recordOrganizationContactState({ error: "", saved: false }, form);
  assert.equal(changed.saved, true);
  assert.match(written.p_summary, /제안서 제출: 제출 예정 → 제출 완료/);
  assert.doesNotMatch(written.p_summary, /1년치프로그램요청/);
  assert.equal(written.p_update_date, "2026-11-08");
});

test("organization follow-up adds a replacement contact and makes it the preferred contact", async () => {
  const createdId = "33333333-3333-3333-3333-333333333333";
  const writes = [];
  const db = {
    from(table) {
      return {
        insert(payload) { writes.push(["insert", table, payload]); return { select() { return { single: async () => ({ data: { id: createdId }, error: null }) }; } }; },
        update(payload) { writes.push(["update", table, payload]); return { eq: async () => ({ error: null }) }; },
      };
    },
    rpc: async () => ({ error: null }),
  };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => db } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("organization_id", "22222222-2222-2222-2222-222222222222");
  form.set("visit_date", "2026-10-20"); form.set("visit_region", "광주 북구");
  form.set("proposal_status", "submitted"); form.set("reaction", "reviewing");
  form.set("contact_method", "call"); form.set("update_date", "2026-10-29");
  form.set("summary", "새 담당자에게 연락");
  form.set("contact_id", "new"); form.set("contact_name", "김새로"); form.set("contact_email", "new@example.com");
  assert.equal((await actions.recordOrganizationContactState({ error: "", saved: false }, form)).saved, true);
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), ["insert", "sales_contacts", { organization_id: "22222222-2222-2222-2222-222222222222", name: "김새로", email: "new@example.com" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(writes[1])), ["update", "sales_organizations", { next_contact_id: createdId }]);
});

test("organization follow-up updates the selected contact's name and email", async () => {
  const contactId = "33333333-3333-3333-3333-333333333333";
  const writes = [];
  const db = {
    from(table) {
      if (table === "sales_contacts") return {
        select() { return { eq() { return { eq() { return { maybeSingle: async () => ({ data: { name: "이전 담당자", email: "old@example.com" }, error: null }) }; } }; } }; },
        update(payload) { writes.push([table, payload]); return { eq() { return { eq: async () => ({ error: null }) }; } }; },
      };
      return { update(payload) { writes.push([table, payload]); return { eq: async () => ({ error: null }) }; } };
    },
    rpc: async () => ({ error: null }),
  };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => db } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("organization_id", "22222222-2222-2222-2222-222222222222");
  form.set("visit_date", "2026-10-20"); form.set("visit_region", "광주 북구");
  form.set("proposal_status", "submitted"); form.set("reaction", "reviewing");
  form.set("contact_method", "call"); form.set("update_date", "2026-10-29");
  form.set("summary", "담당자 정보 수정");
  form.set("contact_id", contactId); form.set("contact_name", "새 이름"); form.set("contact_email", "new@example.com");
  assert.equal((await actions.recordOrganizationContactState({ error: "", saved: false }, form)).saved, true);
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [
    ["sales_contacts", { name: "새 이름", email: "new@example.com" }],
    ["sales_organizations", { next_contact_id: contactId }],
  ]);
});

test("organization follow-up renames only the selected institution and rejects a duplicate name", async () => {
  const organizationId = "22222222-2222-2222-2222-222222222222";
  const writes = [];
  let duplicateId = null;
  const db = {
    from(table) {
      if (table === "sales_activities") return {
        select() { return { eq() { return { order() { return { limit: async () => ({ data: [], error: null }) }; } }; } }; },
      };
      assert.equal(table, "sales_organizations");
      return {
        select() { return { eq() { return { maybeSingle: async () => ({ data: { name: "기존 기관" }, error: null }) }; } }; },
        update(payload) {
          writes.push(payload);
          const query = {
            eq() { return query; }, select() { return query; },
            maybeSingle: async () => ({ data: { id: organizationId }, error: null }),
            then(resolve) { resolve({ error: null }); },
          };
          return query;
        },
      };
    },
    rpc: async (name) => name === "find_sales_organization" ? { data: duplicateId, error: null } : { error: null },
  };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => db } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("organization_id", organizationId); form.set("organization_name", "새 기관명");
  form.set("visit_date", "2026-10-20"); form.set("visit_region", "광주 북구");
  form.set("proposal_status", "submitted"); form.set("reaction", "reviewing");
  form.set("contact_method", "call"); form.set("update_date", "2026-10-29");
  form.set("summary", "기관명 수정");
  assert.equal((await actions.recordOrganizationContactState({ error: "", saved: false }, form)).saved, true);
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), [{ name: "새 기관명" }]);
  writes.length = 0;
  duplicateId = "44444444-4444-4444-4444-444444444444";
  const duplicate = await actions.recordOrganizationContactState({ error: "", saved: false }, form);
  assert.equal(duplicate.saved, false);
  assert.match(duplicate.error, /같은 이름의 기관/);
  assert.equal(writes.length, 0);
});

test("activity edit sends only correction fields, checks version, and refreshes both views", async () => {
  let written;
  let rpcError = null;
  const paths = [];
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath(path) { paths.push(path); } }, "next/navigation": { redirect },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => { assert.equal(name, "edit_sales_activity"); written = args; return { error: rpcError }; },
    }) } }) },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
  });
  const form = new FormData();
  form.set("organization_id", "22222222-2222-2222-2222-222222222222");
  form.set("activity_id", "33333333-3333-3333-3333-333333333333");
  form.set("edit_version", "2"); form.set("occurred_at", "2026-11-01T14:30");
  form.set("contact_id", "44444444-4444-4444-4444-444444444444");
  form.set("reaction", "reviewing"); form.set("summary", "수정한 상담 내용");
  form.set("visit_region", "광주 북구"); form.set("proposal_status", "submitted");
  form.set("contact_method", "call"); form.set("management_updated_on", "2026-11-02");
  const result = await actions.editSalesActivity({ error: "", saved: false }, form);
  assert.equal(result.saved, true);
  assert.equal(written.p_expected_version, 2);
  assert.equal(written.p_occurred_at, "2026-11-01T05:30:00.000Z");
  assert.equal(written.p_management_updated_on, "2026-11-02");
  assert.ok(!("p_follow_up_round" in written));
  assert.ok(paths.includes("/admin/sales"));
  assert.ok(paths.includes("/admin/sales/22222222-2222-2222-2222-222222222222"));
  rpcError = { code: "40001" };
  assert.match((await actions.editSalesActivity({ error: "", saved: false }, form)).error, /다른 관리자/);
  form.set("edit_version", "-1");
  assert.equal((await actions.editSalesActivity({ error: "", saved: false }, form)).saved, false);
});

test("sales lookups distinguish departments at the same school", async () => {
  const lookups = [];
  const supabase = { schema: () => ({
    rpc: async (_, args) => {
      lookups.push(args.p_name);
      return { data: args.p_name, error: null };
    },
  }) };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/calendar-sync": {}, "@/server/google-calendar": {},
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin, supabase }) },
  });
  for (const department of [" 취업지원센터 ", "입학처"]) {
    const result = await actions.createSalesLead({
      organizationId: "12345678-1234-1234-1234-123456789abc", name: "한빛대학교", kind: "school",
      department, contact: {}, imagePath: "", ocrText: "",
    });
    assert.equal(result.error, "");
  }
  assert.deepEqual(lookups, ["한빛대학교 · 취업지원센터", "한빛대학교 · 입학처"]);
});

test("another business card at the same organization adds a contact without another organization card", async () => {
  const proposedId = "12345678-1234-1234-1234-123456789abc";
  const existingId = "22222222-2222-2222-2222-222222222222";
  const writes = [];
  const supabase = { schema() { return {
    rpc: async (name, args) => {
      assert.equal(name, "find_sales_organization");
      assert.equal(args.p_name, "한빛대학교");
      return { data: existingId, error: null };
    },
    from(table) { return { insert(row) {
      writes.push({ table, row });
      if (table === "sales_contacts") return { select() { return { async single() { return { data: { id: "new-contact" }, error: null }; } }; } };
      return Promise.resolve({ error: null });
    } }; },
  }; } };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/calendar-sync": { scheduleCalendarSync() {} },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin, supabase }) },
  });
  const result = await actions.createSalesLead({
    organizationId: proposedId, name: " 한빛대학교 ", kind: "school",
    contact: { name: "이영희", title: "교사", role: "실무 운영", phone: "", mobile: "010-1111-2222", email: "" },
    imagePath: `${proposedId}/11111111-1111-1111-1111-111111111111.jpg`, ocrText: "한빛대학교 이영희",
  });
  assert.equal(result.id, existingId);
  assert.deepEqual(writes.map(({ table }) => table), ["sales_contacts", "sales_business_cards"]);
  assert.equal(writes[0].row.organization_id, existingId);
  assert.equal(writes[0].row.role, "실무 운영");
  assert.equal(writes[1].row.organization_id, existingId);
  assert.equal(writes[1].row.contact_id, "new-contact");
});

test("a card uploaded from an organization page links to its selected contact", async () => {
  const organizationId = "12345678-1234-1234-1234-123456789abc";
  const contactId = "22222222-2222-2222-2222-222222222222";
  let savedCard;
  const supabase = { schema() { return { from(table) {
    if (table === "sales_contacts") return { select() { return { eq() { return { eq() { return { maybeSingle: async () => ({ data: { id: contactId }, error: null }) }; } }; } }; } };
    if (table === "sales_business_cards") return { insert(row) { savedCard = row; return Promise.resolve({ error: null }); } };
    throw new Error(`Unexpected table: ${table}`);
  } }; } };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/calendar-sync": { scheduleCalendarSync() {} },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin, supabase }) },
  });
  const result = await actions.saveBusinessCard({ organizationId, contactId,
    imagePath: `${organizationId}/11111111-1111-1111-1111-111111111111.jpg`, ocrText: "담당자 명함",
    fields: { name: "이영희", organization: "한빛대학교", title: "팀장", phone: "", mobile: "", email: "" },
  });
  assert.equal(result.error, "");
  assert.equal(savedCard.organization_id, organizationId);
  assert.equal(savedCard.contact_id, contactId);
});

test("sales activity records the result and schedules the next action", async () => {
  const organizationId = "12345678-1234-1234-1234-123456789abc";
  const contactId = "22222222-2222-2222-2222-222222222222";
  let rpcArgs;
  const supabase = { schema() { return { rpc: async (name, args) => {
    assert.equal(name, "record_sales_activity");
    rpcArgs = args;
    return { data: "activity-id", error: null };
  } }; } };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/calendar-sync": { scheduleCalendarSync() {} },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin, supabase }) },
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ organization_id: organizationId, contact_id: contactId, activity_type: "email", reaction: "reviewing", summary: "1차 후속 메일 발송", occurred_at: "2026-10-25T14:00", follow_up_round: "1", follow_up_status: "pending", next_action: "2차 후속 전화", next_action_type: "call", next_action_at: "2026-10-30T10:00", next_contact_id: contactId, stage: "contacted" })) form.set(key, value);
  await actions.createSalesActivity(form);
  assert.equal(rpcArgs.p_organization_id, organizationId);
  assert.equal(rpcArgs.p_contact_id, contactId);
  assert.equal(rpcArgs.p_activity_type, "email");
  assert.equal(rpcArgs.p_follow_up_round, 1);
  assert.equal(rpcArgs.p_follow_up_status, "pending");
  assert.equal(rpcArgs.p_occurred_at, "2026-10-25T05:00:00.000Z");
  assert.equal(rpcArgs.p_next_action, "2차 후속 전화");
  assert.equal(rpcArgs.p_next_action_type, "call");
  assert.equal(rpcArgs.p_next_action_at, "2026-10-30T01:00:00.000Z");
  assert.equal(rpcArgs.p_next_contact_id, contactId);
  assert.equal(rpcArgs.p_stage, "contacted");
  form.set("activity_type", "call");
  await assert.rejects(() => actions.createSalesActivity(form), /활동 내용과 다음 행동/);
});

test("first follow-up queue contains only open organizations waiting for second contact", () => {
  const followUp = load("src/features/admin/sales-follow-up.ts", {});
  const base = { stage: "contacted", last_follow_up_round: 1, follow_up_status: "pending", next_action_at: "2026-10-25T10:00:00.000Z" };
  assert.equal(followUp.isFirstFollowUpQueue(base), true);
  assert.equal(followUp.isFirstFollowUpQueue({ ...base, follow_up_status: "waiting_reply" }), true);
  assert.equal(followUp.isFirstFollowUpQueue({ ...base, last_follow_up_round: 2 }), false);
  assert.equal(followUp.isFirstFollowUpQueue({ ...base, follow_up_status: "responded" }), false);
  assert.equal(followUp.isFirstFollowUpQueue({ ...base, stage: "won" }), false);
  assert.equal(followUp.isDueOn(base, "2026-10-25"), true);
  assert.equal(followUp.isDueBefore({ ...base, next_action_at: "2026-10-24T10:00:00.000Z" }, "2026-10-25"), true);
});

test("resume validation enforces allowed extensions and the 5MB boundary", () => {
  const resume = load("src/features/booking/resume.ts", {});
  assert.equal(resume.resumeError("resume.PDF", 5 * 1024 * 1024), "");
  assert.equal(resume.resumeError("resume.doc", 100), "");
  assert.equal(resume.resumeError("resume.docx", 100), "");
  assert.equal(resume.resumeError("resume.JPG", 100), "");
  assert.equal(resume.resumeError("resume.jpeg", 100), "");
  assert.equal(resume.resumeError("resume.png", 100), "");
  assert.equal(resume.resumeError("resume.webp", 100), "");
  assert.ok(resume.resumeError("resume.pdf", 5 * 1024 * 1024 + 1));
  assert.ok(resume.resumeError("resume.pdf", 0));
  assert.ok(resume.resumeError("resume.pdf.exe", 100));
  assert.ok(resume.resumeError("resume.heic", 100));
});

test("resume tickets bind files to the candidate and reject tampering", () => {
  const previous = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_SECRET_KEY = "test-resume-secret";
  try {
    const resume = load("src/server/resumes.ts", { "server-only": {}, "node:crypto": crypto, "../../lib/supabase/service": {}, "@/features/booking/resume": load("src/features/booking/resume.ts", {}) });
    const path = resume.newResumePath("pdf");
    const ticket = resume.resumeTicket(path, " 지원자 ", "01012345678");
    assert.equal(resume.readResumeTicket(ticket, "지원자", "01012345678"), path);
    const imagePath = resume.newResumePath("jpg");
    assert.equal(resume.readResumeTicket(resume.resumeTicket(imagePath, "지원자", "01012345678"), "지원자", "01012345678"), imagePath);
    assert.throws(() => resume.readResumeTicket(ticket, "다른사람", "01012345678"));
    assert.throws(() => resume.readResumeTicket(ticket, "지원자", "01000000000"));
    assert.throws(() => resume.readResumeTicket(`x${ticket}`, "지원자", "01012345678"));
  } finally { if (previous === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = previous; }
});

test("uploaded resumes require matching document or image signatures before a public URL is returned", async () => {
  let file = new Blob(["%PDF-1.7\nresume"]);
  const resume = load("src/server/resumes.ts", {
    "server-only": {}, "node:crypto": crypto, "@/features/booking/resume": load("src/features/booking/resume.ts", {}),
    "../../lib/supabase/service": { createServiceClient: () => ({ storage: { from(bucket) { assert.equal(bucket, "resumes"); return { download: async () => ({ data: file }), getPublicUrl: (path) => ({ data: { publicUrl: `https://storage.example/${path}` } }) }; } } }) },
  });
  assert.equal(await resume.verifyUploadedResume("uploads/test.pdf"), "https://storage.example/uploads/test.pdf");
  file = new Blob(["arbitrary content"]);
  await assert.rejects(() => resume.verifyUploadedResume("uploads/test.pdf"));
  file = new Blob([Buffer.from("d0cf11e0a1b11ae1", "hex")]);
  assert.ok(await resume.verifyUploadedResume("uploads/test.doc"));
  file = new Blob([Buffer.from([0x50, 0x4b, 3, 4]), "word/document.xml"]);
  assert.ok(await resume.verifyUploadedResume("uploads/test.docx"));
  file = new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])]);
  assert.ok(await resume.verifyUploadedResume("uploads/test.jpg"));
  assert.ok(await resume.verifyUploadedResume("uploads/test.jpeg"));
  file = new Blob([Buffer.from("89504e470d0a1a0a", "hex")]);
  assert.ok(await resume.verifyUploadedResume("uploads/test.png"));
  file = new Blob([Buffer.from("RIFFxxxxWEBPVP8 ")]);
  assert.ok(await resume.verifyUploadedResume("uploads/test.webp"));
  file = new Blob(["not an image"]);
  await assert.rejects(() => resume.verifyUploadedResume("uploads/test.jpg"));
});

test("resume cleanup removes only expired unreferenced uploads", async () => {
  const base = "https://example.supabase.co/storage/v1/object/public/resumes/";
  const referenced = "uploads/11111111-1111-4111-8111-111111111111.pdf";
  const orphan = "uploads/22222222-2222-4222-8222-222222222222.jpg";
  const recent = "uploads/33333333-3333-4333-8333-333333333333.pdf";
  const removed = [];
  const files = [
    { id: "1", name: referenced.slice(8), created_at: "2026-12-01T00:00:00Z" },
    { id: "2", name: orphan.slice(8), created_at: "2026-12-01T00:00:00Z" },
    { id: "3", name: recent.slice(8), created_at: "2026-12-03T00:00:00Z" },
  ];
  const resume = load("src/server/resumes.ts", {
    "server-only": {}, "node:crypto": crypto, "@/features/booking/resume": load("src/features/booking/resume.ts", {}),
    "../../lib/supabase/service": { createServiceClient: () => ({
      schema: () => ({ from: () => ({ select: () => ({ not: () => ({ order: () => ({ range: async () => ({ data: [{ resume_url: base + referenced }], error: null }) }) }) }) }) }),
      storage: { from: () => ({
        list: async () => ({ data: files, error: null }),
        remove: async (paths) => { removed.push(...paths); return { error: null }; },
      }) },
    }) },
  });
  const result = await resume.pruneUnreferencedResumes(new Date("2026-12-03T02:00:00Z"));
  assert.equal(result.scanned, 3);
  assert.equal(result.removed, 1);
  assert.deepEqual(removed, [orphan]);
});

test("cancelled reservation cleanup removes returned files and reports retries", async () => {
  const prefix = "https://example.supabase.co/storage/v1/object/public/resumes/uploads/";
  const first = "11111111-1111-4111-8111-111111111111.pdf";
  const second = "22222222-2222-4222-8222-222222222222.jpg";
  const removed = [];
  const audits = [];
  let calls = 0;
  const cleanup = load("src/server/cancelled-interview-retention.ts", {
    "server-only": {},
    "../../lib/supabase/service": { createServiceClient: () => ({
      schema: () => ({ from: () => ({ insert: async (row) => { audits.push(row); return { error: null }; } }), rpc: async () => {
        calls++;
        return { data: [
          { reservation_id: 1, resume_url: prefix + first },
          { reservation_id: 2, resume_url: prefix + second },
          { reservation_id: 3, resume_url: null },
        ], error: null };
      } }),
      storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: prefix } }) }) },
    }) },
    "@/server/resumes": { removeUploadedResume: async (path) => { removed.push(path); return path.endsWith(".pdf"); } },
  });
  const result = await cleanup.purgeExpiredCancelledInterviews();
  assert.equal(calls, 1);
  assert.equal(result.deleted, 3);
  assert.equal(result.resumesRemoved, 1);
  assert.equal(result.filesPending, 1);
  assert.deepEqual(removed, [`uploads/${first}`, `uploads/${second}`]);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].status, "completed");
  assert.equal(audits[0].deleted_count, 3);
});

test("booking persists verified resume URLs and cleans files on a slot conflict", async () => {
  for (const conflict of [false, true]) {
    let saved, cleaned = false;
    const action = load("src/app/(candidate)/booking/actions.ts", {
      "@/features/booking/dates": bookingDates, "@/features/booking/time-slots": timeSlots,
      "@/features/booking/interview-owner": interviewOwner,
      "@/server/resumes": { readResumeTicket: () => "uploads/file.pdf", verifyUploadedResume: async () => "https://storage.example/resume.pdf", removeUploadedResume: async () => { cleaned = true; } },
      "../../../../lib/supabase/server": { createClient: async () => ({ schema: () => ({ from: () => ({ insert: async (row) => { saved = row; return { error: conflict ? { code: "23505" } : null }; } }) }) }) },
    });
    const result = await action.createInterview({ name: "지원자", phone: "01012345678", interviewDate: "2027-01-15", interviewTime: "10:00", resumeTicket: "signed-ticket" });
    assert.equal(saved.resume_url, "https://storage.example/resume.pdf");
    assert.equal(result.success, !conflict);
    assert.equal(cleaned, conflict);
  }
});

test("dynamic booking dates support future months and reject invalid dates", () => {
  assert.equal(bookingDates.isBookingDate("2027-01-15"), true);
  assert.equal(bookingDates.isBookingDate("2026-02-30"), false);
  assert.equal(bookingDates.isBookingDate("2026-13-01"), false);
});

test("Google tokens are authenticated ciphertext and event IDs are stable", () => {
  const values = { GOOGLE_CLIENT_ID: "test", GOOGLE_CLIENT_SECRET: "test", APP_URL: "https://example.com", CALENDAR_TOKEN_KEY: "ab".repeat(32) };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    const calendar = load("src/server/google-calendar.ts", { "server-only": {}, "node:crypto": crypto, "../../lib/supabase/service": {} });
    const encrypted = calendar.encryptToken("private-refresh-token");
    assert.ok(!encrypted.includes("private-refresh-token"));
    assert.equal(calendar.decryptToken(encrypted), "private-refresh-token");
    const parts = encrypted.split(".");
    parts[1] = Buffer.alloc(16).toString("base64url");
    assert.throws(() => calendar.decryptToken(parts.join(".")));
    assert.match(calendar.googleEventId("9223372036854775807"), /^[0-9a-v]{5,1024}$/);
    assert.equal(calendar.googleEventId("2"), calendar.googleEventId("2"));
    assert.notEqual(calendar.googleEventId("2"), calendar.googleEventId("3"));
    assert.match(calendar.salesEventId("12345678-1234-1234-1234-123456789abc"), /^[0-9a-v]{5,1024}$/);
    assert.notEqual(calendar.salesEventId("12345678-1234-1234-1234-123456789abc"), calendar.googleEventId("2"));
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("sales meeting sync creates a Google event and removes it after cancellation", async () => {
  for (const status of ["scheduled", "cancelled"]) {
    const requests = [], deleted = [];
    let claimed = false;
    const db = {
      rpc: async (name) => name === "claim_google_calendar_jobs" ? { data: [] } : { data: claimed ? [] : [{ meeting_id: "meeting-id", version: 3 }] },
      from(table) {
        if (table === "sales_meetings") return { select() { return { eq() { return { maybeSingle: async () => ({ data: { title: "상담", starts_at: "2026-10-26T01:00:00Z", ends_at: "2026-10-26T02:00:00Z", location: "서울", status, organization_id: "org-id" } }) }; } }; } };
        if (table === "sales_organizations") return { select() { return { eq() { return { maybeSingle: async () => ({ data: { name: "학교" } }) }; } }; } };
        return { delete() { return { eq(key, value) { deleted.push([key, value]); return { eq: async (otherKey, otherValue) => { deleted.push([otherKey, otherValue]); return {}; } }; } }; } };
      },
    };
    const sync = load("src/server/calendar-sync.ts", {
      "server-only": {}, "next/server": {}, "../../lib/supabase/service": { createServiceClient: () => ({ schema: () => db }) },
      "@/server/google-calendar": {
        getCalendarConnection: async () => ({ calendar_id: "primary" }), calendarAccessToken: async () => "token", salesEventId: () => "sales-event-id",
        googleRequest: async (_token, _calendar, path, init) => { requests.push({ path, ...init }); return { ok: init.method !== "PUT", status: init.method === "PUT" ? 404 : 200 }; },
      },
    });
    const originalRpc = db.rpc;
    db.rpc = async (name) => { if (name === "claim_sales_calendar_jobs") { const result = await originalRpc(name); claimed = true; return result; } return originalRpc(name); };
    const result = await sync.syncCalendarQueue();
    assert.equal(result.processed, 1);
    assert.deepEqual(deleted, [["meeting_id", "meeting-id"], ["version", 3]]);
    assert.deepEqual(requests.map((request) => request.method), status === "cancelled" ? ["DELETE"] : ["PUT", "POST"]);
    if (status === "scheduled") assert.equal(JSON.parse(requests.at(-1).body).summary, "영업 미팅 · 학교");
  }
});

test("proposal save uses the expected revision and reports concurrent edits", async () => {
  const compared = [];
  let conflict = false;
  const query = {
    eq(key, value) { compared.push([key, value]); return this; },
    select() { return this; },
    async maybeSingle() { return { data: conflict ? null : { revision_number: 4, organization_id: "org-id" } }; },
  };
  const supabase = { schema(name) {
    assert.equal(name, "scheduler");
    return { from(table) {
      assert.equal(table, "sales_proposals");
      return { update(row) { assert.equal(row.revision_number, 4); return query; } };
    } };
  } };
  const actions = load("src/app/admin/sales/actions.ts", {
    "next/cache": { revalidatePath() {} }, "next/navigation": { redirect },
    "@/server/calendar-sync": { scheduleCalendarSync() {} },
    "@/server/google-calendar": { getCalendarConnection: async () => null },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase }) },
  });
  const proposalId = "12345678-1234-1234-1234-123456789abc";
  const saved = await actions.saveProposal(proposalId, 3, "제안", "내용");
  assert.equal(saved.error, "");
  assert.equal(saved.revision, 4);
  assert.deepEqual(compared, [["id", proposalId], ["revision_number", 3]]);
  conflict = true;
  assert.match((await actions.saveProposal(proposalId, 3, "제안", "수정")).error, /다른 곳에서 수정/);
});

test("Google sync creates, updates, cancels and excludes manager bookings from the primary calendar", async () => {
  for (const status of ["confirmed", "existing", "cancelled", "manager", "failure"]) {
    const requests = [], acknowledgements = [], failures = [];
    const jobs = [{ reservation_id: "2", version: 7 }];
    let claimed = false;
    const db = { rpc: async () => { const data = claimed ? [] : jobs; claimed = true; return { data }; }, from(table) {
      if (table === "interviews") return { select() { return { eq() { return { maybeSingle: async () => ({ data: { name: "지원자", interview_date: "2026-10-16", interview_time: "11:00", status: status === "manager" ? "confirmed" : status, owner_id: status === "manager" ? "manager-id" : null } }) }; } }; } };
      return { delete() { return { eq(key, value) { acknowledgements.push([key, value]); return { eq: async (key2, value2) => { acknowledgements.push([key2, value2]); return {}; } }; } }; }, update(value) { failures.push(value); return { eq() { return { eq: async () => ({}) }; } }; } };
    } };
    const sync = load("src/server/calendar-sync.ts", {
      "server-only": {}, "next/server": {}, "../../lib/supabase/service": { createServiceClient: () => ({ schema: () => db }) },
      "@/server/google-calendar": {
        getCalendarConnection: async () => ({ calendar_id: "primary" }), calendarAccessToken: async () => "token", googleEventId: () => "event-id",
        googleRequest: async (_token, _calendar, path, init) => {
          requests.push({ path, ...init });
          return { ok: status !== "failure" && (status === "existing" || init.method !== "PUT"), status: status === "failure" ? 503 : status !== "existing" && init.method === "PUT" ? 404 : 200 };
        },
      },
    });
    const result = await sync.syncCalendarQueue();
    if (status === "failure") { assert.equal(result.failed, 1); assert.equal(acknowledgements.length, 0); assert.equal(failures.length, 1); }
    else {
      assert.equal(result.processed, 1);
      assert.deepEqual(acknowledgements, [["reservation_id", "2"], ["version", 7]]);
      if (status === "cancelled" || status === "manager") assert.deepEqual(requests.map((request) => request.method), ["DELETE"]);
      else {
        assert.deepEqual(requests.map((r) => r.method), status === "existing" ? ["PUT"] : ["PUT", "POST"]);
        const event = JSON.parse(requests.at(-1).body);
        assert.equal(event.start.dateTime, "2026-10-16T02:00:00.000Z");
        assert.equal(event.end.dateTime, "2026-10-16T02:30:00.000Z");
        assert.equal(event.extendedProperties.private.reservationId, "2");
      }
    }
  }
});

test("calendar sync endpoint requires the correct server secret", async () => {
  const previous = process.env.CALENDAR_SYNC_SECRET;
  process.env.CALENDAR_SYNC_SECRET = "s".repeat(32);
  let calls = 0;
  try {
    const route = load("src/app/api/calendar/sync/route.ts", {
      "node:crypto": crypto, "next/server": { NextResponse },
      "@/server/calendar-sync": { syncCalendarQueue: async () => { calls++; return { processed: 1, failed: 0 }; } },
    });
    assert.equal((await route.POST(new NextRequest("https://example.com/api/calendar/sync"))).status, 401);
    assert.equal(calls, 0);
    assert.equal((await route.POST(new NextRequest("https://example.com/api/calendar/sync", { headers: { authorization: `Bearer ${process.env.CALENDAR_SYNC_SECRET}` } }))).status, 200);
    assert.equal(calls, 1);
  } finally { if (previous === undefined) delete process.env.CALENDAR_SYNC_SECRET; else process.env.CALENDAR_SYNC_SECRET = previous; }
});

test("cancelled reservation cleanup endpoint rejects requests without the cron secret", async () => {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "r".repeat(32);
  let calls = 0;
  try {
    const route = load("src/app/api/reservations/cleanup/route.ts", {
      "node:crypto": crypto, "next/server": { NextResponse },
      "@/server/cancelled-interview-retention": { purgeExpiredCancelledInterviews: async () => { calls++; return { deleted: 0, resumesRemoved: 0, filesPending: 0 }; } },
    });
    assert.equal((await route.GET(new NextRequest("https://example.com/api/reservations/cleanup"))).status, 401);
    assert.equal(calls, 0);
    assert.equal((await route.GET(new NextRequest("https://example.com/api/reservations/cleanup", { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }))).status, 200);
    assert.equal(calls, 1);
  } finally { if (previous === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = previous; }
});

test("Google calendar actions verify administrator access before private reads", async () => {
  const actions = load("src/app/admin/calendar-actions.ts", {
    "@/server/admin-auth": { requireAdmin: async () => { throw new Error("DENIED"); } },
    "@/server/google-calendar": {}, "@/server/calendar-sync": {}, "../../../lib/supabase/service": {}, "next/cache": {},
  });
  await assert.rejects(() => actions.getGoogleCalendarMonth("2026-10"), /DENIED/);
  await assert.rejects(() => actions.retryCalendarSync(), /DENIED/);
  await assert.rejects(() => actions.disconnectGoogleCalendar(), /DENIED/);
});

test("Google retry reports when no eligible reservation is queued", async () => {
  const actions = load("src/app/admin/calendar-actions.ts", {
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin }) },
    "@/server/google-calendar": {},
    "@/server/calendar-sync": { syncCalendarQueue: async () => ({ processed: 0, failed: 0 }) },
    "../../../lib/supabase/service": {}, "next/cache": {},
  });
  const result = await actions.retryCalendarSync();
  assert.equal(result.error, "");
  assert.match(result.message, /대기열에 없습니다/);
  assert.match(result.message, /중간관리자 예약/);
});

test("admin November calendar reads events from primary and another Google calendar", async () => {
  const queried = [];
  const actions = load("src/app/admin/calendar-actions.ts", {
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin }) },
    "@/server/google-calendar": {
      calendarConfig() {}, getCalendarConnection: async () => ({ owner_id: admin.id, calendar_id: "primary" }),
      calendarAccessToken: async () => "token", googleCalendarListRequest: async () => ({ ok: true, status: 200, json: async () => ({ items: [{ id: "primary@example.com", summary: "기본", primary: true }, { id: "samsung@example.com", summary: "삼성 일정" }] }) }),
      googleRequest: async (_token, calendarId) => { queried.push(calendarId); return { ok: true, json: async () => ({ items: calendarId === "samsung@example.com" ? [{ id: "shared-id", summary: "11월 미팅", start: { dateTime: "2026-11-04T10:00:00+09:00" }, end: { dateTime: "2026-11-04T11:00:00+09:00" } }] : [] }) }; },
    },
    "../../../lib/supabase/service": { createServiceClient: () => ({ schema: () => ({ from: () => ({ select: async () => ({ count: 0 }) }) }) }) },
    "@/server/calendar-sync": { syncCalendarQueue() {} }, "next/cache": { revalidatePath() {} },
  });
  const result = await actions.getGoogleCalendarMonth("2026-11");
  assert.equal(result.account, "primary@example.com");
  assert.equal(result.calendars.length, 2);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].start, "2026-11-04T10:00");
  assert.equal(result.events[0].calendar, "삼성 일정");
  assert.deepEqual(queried.sort(), ["primary@example.com", "samsung@example.com"].sort());
});

test("old Google authorization keeps primary events and requests reconnection", async () => {
  const actions = load("src/app/admin/calendar-actions.ts", {
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin }) },
    "@/server/google-calendar": {
      calendarConfig() {}, getCalendarConnection: async () => ({ owner_id: admin.id, calendar_id: "primary" }),
      calendarAccessToken: async () => "token", googleCalendarListRequest: async () => ({ ok: false, status: 403 }),
      googleRequest: async () => ({ ok: true, json: async () => ({ items: [{ id: "old", summary: "기존 일정", start: { date: "2026-11-05" }, end: { date: "2026-11-06" } }] }) }),
    },
    "../../../lib/supabase/service": { createServiceClient: () => ({ schema: () => ({ from: () => ({ select: async () => ({ count: 0 }) }) }) }) },
    "@/server/calendar-sync": { syncCalendarQueue() {} }, "next/cache": { revalidatePath() {} },
  });
  const result = await actions.getGoogleCalendarMonth("2026-11");
  assert.equal(result.events.length, 1);
  assert.match(result.error, /Google 다시 연결/);
});

test("candidate cancellation scopes RPC to id, name and phone", async () => {
  const calls = [];
  const { cancelCandidateReservation } = load("src/app/(candidate)/application/actions.ts", {
    "next/cache": { revalidatePath() {} },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/time-slots": timeSlots,
    "../../../../lib/supabase/service": { createServiceClient() { throw new Error("not needed"); } },
    "../../../../lib/supabase/server": { createClient: async () => ({ schema() { return { rpc: async (fn, args) => {
      calls.push({ fn, args }); return { data: true, error: null };
    } }; } }) },
  });
  assert.equal((await cancelCandidateReservation({ name: " 박민지 ", phone: "01012345678" }, 2)).error, "");
  assert.equal(calls[0].fn, "cancel_candidate_reservation");
  assert.equal(calls[0].args.p_name, "박민지");
  assert.equal(calls[0].args.p_id, "2");
  assert.ok((await cancelCandidateReservation({ name: "", phone: "" }, 2)).error);
  assert.equal(calls.length, 1);
});

test("admin cancellation requires authorization and rejects unchanged bookings", async () => {
  let authorized = false;
  const { cancelAdminReservation } = load("src/app/admin/reservation-actions.ts", {
    "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireInterviewStaff: async () => {
      authorized = true;
      return { supabase: { schema() { return { rpc: async (fn, args) => {
        assert.equal(fn, "cancel_admin_reservation"); assert.equal(args.p_id, "2");
        return { data: false, error: null };
      } }; } } };
    } },
  });
  assert.ok((await cancelAdminReservation(2)).error);
  assert.equal(authorized, true);
});

test("fixed time grid spans 09:00 to 21:00 and displays AM/PM labels", () => {
  assert.equal(timeSlots.ALL_TIMES.length, 25);
  assert.equal(timeSlots.ALL_TIMES[0], "09:00");
  assert.equal(timeSlots.ALL_TIMES.at(-1), "21:00");
  assert.equal(timeSlots.displayTime("12:30"), "12:30");
  assert.equal(timeSlots.displayTime("18:30"), "6:30");
});

test("only explicitly opened, unbooked times can be selected", () => {
  const open = timeSlots.openTimes([
    { interview_time: "09:00", enabled: false, booked: false },
    { interview_time: "09:30", enabled: true, booked: false },
    { interview_time: "10:00", enabled: true, booked: true },
    { interview_time: "10:30", booked: false },
  ]);
  assert.equal(open.length, 1);
  assert.equal(open[0], "09:30");
  assert.equal(timeSlots.openTimes([]).length, 0);
});

test("opening a previously missing time slot updates the visible state immediately", () => {
  const missing = timeSlots.setSlotEnabled([], "12:00", true);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].interview_time, "12:00");
  assert.equal(missing[0].enabled, true);
  assert.equal(missing[0].booked, false);
  assert.equal(timeSlots.setSlotEnabled(missing, "12:00", false)[0].enabled, false);
  const booked = [{ interview_time: "12:00", enabled: false, booked: true }];
  assert.equal(timeSlots.setSlotEnabled(booked, "12:00", true)[0].booked, true);
});

test("admin time controls authorize before saving and reject unsupported slots", async () => {
  let authorized = 0;
  const saved = [];
  const { setTimeSlot, closeAllTimeSlots, addBookingDate } = load("src/app/admin/time-actions.ts", {
    "@/server/admin-auth": { requireInterviewStaff: async () => {
      authorized++;
      return { user: admin, supabase: { schema(name) {
        assert.equal(name, "scheduler");
        return { from(table) {
          assert.equal(table, "interview_time_slots");
          return { upsert: async (row) => { saved.push(row); return { error: null }; } };
        } };
      } } };
    } },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/time-slots": timeSlots,
    "@/features/booking/interview-owner": interviewOwner,
    "../../../lib/supabase/admin-role": { isAdmin },
    "next/cache": { revalidatePath() {} },
  });
  assert.equal((await setTimeSlot("2026-10-12", "18:30", true)).error, "");
  assert.equal(saved[0].interview_time, "18:30");
  assert.equal(saved[0].enabled, true);
  assert.equal(saved[0].owner_id, interviewOwner.DEFAULT_SLOT_OWNER);
  assert.ok((await setTimeSlot("2026-10-12", "21:30", true)).error);
  assert.equal(authorized, 2);
  assert.equal(saved.length, 1);
  assert.equal((await closeAllTimeSlots("2026-10-12")).error, "");
  assert.equal(saved[1].length, 25);
  assert.equal(saved[1].every((row) => row.interview_date === "2026-10-12" && row.enabled === false), true);
  assert.ok((await closeAllTimeSlots("2026-02-30")).error);
  assert.equal(saved.length, 2);
  assert.equal((await addBookingDate("2099-01-15")).error, "");
  assert.equal(saved[2].length, 25);
  assert.equal(saved[2].every((row) => row.interview_date === "2099-01-15" && row.enabled === false), true);
});

test("middle manager opens only a slot owned by their account", async () => {
  const owner = "69fb47c1-c94a-4b02-8cfd-717f7b2ace4a";
  let saved;
  const { setTimeSlot } = load("src/app/admin/time-actions.ts", {
    "@/server/admin-auth": { requireInterviewStaff: async () => ({ user: { id: owner, app_metadata: { role: "instructor" } }, supabase: { schema: () => ({ from: () => ({ upsert: async (row, options) => { saved = { row, options }; return { error: null }; } }) }) } }) },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/time-slots": timeSlots,
    "@/features/booking/interview-owner": interviewOwner,
    "../../../lib/supabase/admin-role": { isAdmin },
  });
  assert.equal((await setTimeSlot("2027-01-15", "12:00", true)).error, "");
  assert.equal(saved.row.owner_id, owner);
  assert.equal(saved.options.onConflict, "owner_id,interview_date,interview_time");
});

test("availability requests use date-scoped RPC and fail closed", async () => {
  let queried = false;
  const { getTimeSlots } = load("src/app/(candidate)/booking/availability.ts", {
    "../../../../lib/supabase/server": { createClient: async () => ({ schema() {
      return { rpc: async (fn, args) => {
        assert.equal(fn, "get_interview_time_slots");
        assert.equal(args.p_date, "2026-10-12");
        queried = true;
        return { data: null, error: { code: "missing migration" } };
      } };
    } }) },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/interview-owner": interviewOwner,
  });
  const result = await getTimeSlots("2026-10-12");
  assert.equal(queried, true);
  assert.equal(result.slots.length, 0);
  assert.ok(result.error);
});

test("manager booking availability uses only the dedicated owner RPC", async () => {
  const owner = "69fb47c1-c94a-4b02-8cfd-717f7b2ace4a";
  const calls = [];
  const availability = load("src/app/(candidate)/booking/availability.ts", {
    "../../../../lib/supabase/server": { createClient: async () => ({ schema: () => ({ rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: [], error: null };
    } }) }) },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/interview-owner": interviewOwner,
  });
  assert.equal((await availability.getBookingDates(owner)).error, "");
  assert.equal((await availability.getTimeSlots("2027-01-15", owner)).error, "");
  assert.deepEqual(calls.map((call) => call.name), ["get_interview_dates_for_owner", "get_interview_time_slots_for_owner"]);
  assert.equal(calls[0].args.p_owner, owner);
  assert.equal(calls[1].args.p_owner, owner);
  assert.ok((await availability.getBookingDates("bad-owner")).error);
  assert.equal(calls.length, 2);
});

test("candidate review scopes RPC requests and rejects invalid updates", async () => {
  const calls = [];
  const actions = load("src/app/(candidate)/application/actions.ts", {
    "next/cache": { revalidatePath() {} },
    "../../../../lib/supabase/server": { createClient: async () => ({ schema(name) {
      assert.equal(name, "scheduler");
      return { rpc: async (fn, args) => {
        calls.push({ fn, args });
        return { data: fn.startsWith("find_candidate_reservations") ? [] : true, error: null };
      } };
    } }) },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/time-slots": timeSlots,
    "@/features/booking/interview-owner": interviewOwner,
    "../../../../lib/supabase/service": { createServiceClient() { throw new Error("not needed"); } },
  });
  const candidate = { name: " 홍길동 ", phone: "010-1234-5678" };
  assert.equal((await actions.findCandidateReservations(candidate)).error, "");
  assert.equal(calls[0].args.p_name, "홍길동");
  assert.equal(calls[0].args.p_phone, candidate.phone);
  const id = 2;
  assert.equal((await actions.updateCandidateReservation(candidate, id, "2026-10-12", "10:00")).error, "");
  assert.equal(calls[1].args.p_id, "2");
  assert.equal(calls[1].args.p_phone, candidate.phone);
  assert.ok((await actions.updateCandidateReservation(candidate, id, "2026-02-30", "10:00")).error);
  assert.ok((await actions.findCandidateReservations({ name: "", phone: "" })).error);
  assert.equal(calls.length, 2);
});

test("candidate resume replacement verifies ownership before swapping and removes the previous upload after saving", async () => {
  const oldPath = "uploads/11111111-1111-4111-8111-111111111111.pdf";
  const newPath = "uploads/22222222-2222-4222-8222-222222222222.pdf";
  const base = "https://example.supabase.co/storage/v1/object/public/resumes/";
  const removed = [];
  let ownerName = "다른 지원자";
  let updates = 0;
  const read = { eq() { return this; }, maybeSingle: async () => ({ data: {
    id: 2, name: ownerName, phone: "010-1234-5678", status: "confirmed", hired_at: null, resume_url: base + oldPath,
  }, error: null }) };
  const write = { eq() { return this; }, is() { return this; }, select() { return this; }, maybeSingle: async () => ({ data: { id: 2 }, error: null }) };
  const actions = load("src/app/(candidate)/application/actions.ts", {
    "next/cache": { revalidatePath() {} },
    "../../../../lib/supabase/server": { createClient: async () => ({}) },
    "../../../../lib/supabase/service": { createServiceClient: () => ({
      storage: { from: () => ({ getPublicUrl: (path) => ({ data: { publicUrl: base + path } }) }) },
      schema: () => ({ from: () => ({ select: () => read, update: () => { updates++; return write; } }) }),
    }) },
    "@/server/resumes": {
      readResumeTicket: () => newPath,
      verifyUploadedResume: async () => base + newPath,
      removeUploadedResume: async (path) => { removed.push(path); },
    },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/time-slots": timeSlots,
  });
  const candidate = { name: "홍길동", phone: "01012345678" };
  assert.match((await actions.replaceCandidateResume(candidate, 2, "ticket")).error, /수정할 예약/);
  assert.deepEqual(removed, [newPath]);
  assert.equal(updates, 0);
  ownerName = "홍길동";
  assert.equal((await actions.replaceCandidateResume(candidate, 2, "ticket")).error, "");
  assert.equal(updates, 1);
  assert.deepEqual(removed, [newPath, oldPath]);
});

test("candidate booking accepts only name and phone and omits email in insert", async () => {
  let inserted;
  const { createInterview } = load("src/app/(candidate)/booking/actions.ts", {
    "../../../../lib/supabase/server": { createClient: async () => ({
      schema(name) {
        assert.equal(name, "scheduler");
        return { from(table) {
          assert.equal(table, "interviews");
          return { insert: async (row) => { inserted = row; return { error: null }; } };
        } };
      },
    }) },
    "@/features/booking/dates": bookingDates,
    "@/features/booking/time-slots": timeSlots,
    "@/features/booking/interview-owner": interviewOwner,
  });
  const input = { name: " 홍길동 ", phone: " 010-1234-5678 ", interviewDate: "2026-10-12", interviewTime: "10:00" };
  assert.equal((await createInterview(input)).success, true);
  assert.equal(inserted.name, "홍길동");
  assert.equal(inserted.phone, "010-1234-5678");
  assert.equal(Object.hasOwn(inserted, "email"), false);
  inserted = undefined;
  assert.equal((await createInterview({ ...input, phone: "invalid" })).success, false);
  assert.equal(inserted, undefined);
  const owner = "69fb47c1-c94a-4b02-8cfd-717f7b2ace4a";
  assert.equal((await createInterview({ ...input, ownerId: owner })).success, true);
  assert.equal(inserted.owner_id, owner);
});

test("only trusted app_metadata grants administrator access", () => {
  assert.equal(isAdmin(admin), true);
  assert.equal(isAdmin({ app_metadata: { role: "super_admin" } }), true);
  assert.equal(isAdmin({ app_metadata: { role: "instructor" } }), false);
  assert.equal(isInterviewStaff({ app_metadata: { role: "instructor" } }), true);
  assert.equal(isSalesStaff({ app_metadata: { role: "instructor" } }), true);
  assert.equal(isSalesStaff({ app_metadata: {}, user_metadata: { role: "instructor" } }), false);
  assert.equal(isInterviewStaff({ app_metadata: {}, user_metadata: { role: "instructor" } }), false);
  assert.equal(isAdmin({ app_metadata: {}, user_metadata: { role: "admin" } }), false);
  assert.equal(isAdmin({ app_metadata: { role: "candidate" } }), false);
});

test("hiring action calls the scoped RPC and refreshes the interview dashboard", async () => {
  const calls = [];
  const { setHiringDecision } = load("src/app/admin/reservation-actions.ts", {
    "next/cache": { revalidatePath: (path) => calls.push(path) },
    "@/server/admin-auth": { requireInterviewStaff: async () => ({ supabase: { schema(name) {
      assert.equal(name, "scheduler");
      return { rpc: async (name, args) => { calls.push([name, args.p_id]); return { data: true, error: null }; } };
    } } }) },
  });
  assert.equal((await setHiringDecision(7, true)).error, "");
  assert.equal((await setHiringDecision(7, false)).error, "");
  assert.ok((await setHiringDecision("bad", true)).error);
  assert.deepEqual(calls, [["hire_admin_reservation", "7"], "/admin", ["unhire_admin_reservation", "7"], "/admin"]);
});

test("member approval protects administrators and grants only hired applicants without an email step", async () => {
  let target = { id: "11111111-1111-4111-8111-111111111111", app_metadata: { role: "admin" }, user_metadata: { requested_role: "instructor" }, email_confirmed_at: "2026-11-01" };
  const updates = [];
  const { setInstructorAccess } = load("src/app/admin/members/actions.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin }) },
    "../../../../lib/supabase/service": { createServiceClient: () => ({ schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 7, name: "김강사", email: null, hired_at: "2026-11-01" }, error: null }) }) }) }) }), auth: { admin: {
      getUserById: async () => ({ data: { user: target }, error: null }),
      updateUserById: async (_id, attributes) => { updates.push(attributes); return { error: null }; },
    } } }) },
  });
  const form = new FormData(); form.set("id", target.id); form.set("action", "approve");
  await assert.rejects(setInstructorAccess(form), /result=protected/);
  assert.equal(updates.length, 0);
  target = { ...target, app_metadata: {}, email_confirmed_at: null };
  await assert.rejects(setInstructorAccess(form), /result=unlinked/);
  assert.equal(updates.length, 0);
  target = { ...target, app_metadata: { promotion_candidate_id: "7" }, user_metadata: { requested_role: "instructor", full_name: "김강사" } };
  await assert.rejects(setInstructorAccess(form), /result=approved/);
  assert.equal(updates[0].app_metadata.role, "instructor");
  assert.equal(updates[0].email_confirm, true);
});

test("instructor signup creates a linked account without granting an app role or sending verification", async () => {
  let payload;
    const { registerInstructor } = load("src/app/admin/signup/actions.ts", {
      "../../../../lib/supabase/service": { createServiceClient: () => ({
        schema: () => ({ from: () => ({ select: () => ({ eq: () => ({ not: () => ({ limit: async () => ({ data: [{ id: 7, name: "김강사", phone: "010-1234-5678", email: null, hired_at: "2026-11-01" }], error: null }) }) }) }) }) }),
        auth: { admin: { createUser: async (input) => { payload = input; return { data: { user: { id: "user-1" } }, error: null }; } } },
      }) },
      "@/features/admin/promotion-request": load("src/features/admin/promotion-request.ts", {}),
    });
    const form = new FormData(); form.set("name", " 김강사 "); form.set("phone", "01012345678"); form.set("email", "TEACHER@example.com"); form.set("password", "strong-pass-123");
    assert.equal((await registerInstructor({ error: "", success: false }, form)).success, true);
    assert.equal(payload.email, "teacher@example.com");
    assert.equal(payload.email_confirm, true);
    assert.equal(payload.user_metadata.requested_role, "instructor");
    assert.equal(payload.app_metadata.promotion_candidate_id, "7");
    assert.equal(Object.hasOwn(payload.app_metadata, "role"), false);
});

test("school activity corrections use versioned RPCs and refresh school and manager views", async () => {
  const calls = [];
  const refreshed = [];
  let rpcError = null;
  const actions = load("src/app/admin/schools/activity-actions.ts", {
    "next/cache": { revalidatePath(path) { refreshed.push(path); } },
    "@/server/admin-auth": { requireSalesStaff: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => { calls.push({ name, args }); return { data: true, error: rpcError }; },
    }) } }) },
    "@/features/admin/school-filters": { schoolUuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
  });
  const schoolId = "22222222-2222-2222-2222-222222222222";
  const activityId = "33333333-3333-3333-3333-333333333333";
  const base = { schoolId, activityId, expectedVersion: 2 };
  const correction = { ...base, contactDate: "2026-11-10", updateDate: "2026-11-12",
    contactName: "김선생", contactEmail: "teacher@example.com", contactPhone: "010-1234-5678",
    contactMethod: "call", proposalStatus: "submitted", reaction: "interested", newNote: "교정한 상담 내용" };
  const editResult = await actions.editSchoolActivity(correction);
  assert.equal(editResult.saved, true, JSON.stringify(editResult));
  assert.equal(calls[0].name, "edit_school_contact_activity");
  assert.equal(calls[0].args.p_expected_version, 2);
  assert.equal(calls[0].args.p_contact_phone, "010-1234-5678");
  assert.equal(calls[0].args.p_new_note, "교정한 상담 내용");
  assert.deepEqual(refreshed, [`/admin/schools/${schoolId}`, "/admin/schools", "/admin/members"]);
  assert.equal((await actions.deleteSchoolActivity(base)).saved, true);
  assert.equal(calls[1].name, "delete_school_contact_activity");
  assert.equal(calls[1].args.p_expected_version, 2);
  rpcError = { code: "40001" };
  assert.match((await actions.editSchoolActivity(correction)).error, /새로고침/);
  assert.equal((await actions.deleteSchoolActivity({ ...base, expectedVersion: -1 })).saved, false);
  assert.equal(calls.length, 3);
});

test("school activity overview attributes records to the actual writer and sorts by save time", () => {
  const { groupSchoolActivitiesByRecorder } = load("src/features/admin/school-activity-model.ts", {});
  const school = { id: "school-1", name: "가 학교", province: "전라남도", district: "장성군" };
  const base = { school_id: school.id, contact_date: "2026-11-10", contact_method: "call", proposal_status: null, reaction: null, new_note: null, change_summary: "반응 변경" };
  const grouped = groupSchoolActivitiesByRecorder([school], [
    { ...base, id: "manager-old", recorded_by: "manager", created_at: "2026-11-15T01:00:00Z" },
    { ...base, id: "admin-note", recorded_by: "admin", created_at: "2026-11-15T02:00:00Z" },
    { ...base, id: "manager-new", recorded_by: "manager", created_at: "2026-11-15T03:00:00Z", new_note: "자료 재발송" },
  ]);
  assert.deepEqual(Array.from(grouped.get("manager"), (item) => item.id), ["manager-new", "manager-old"]);
  assert.deepEqual(Array.from(grouped.get("admin"), (item) => item.id), ["admin-note"]);
  assert.equal(grouped.get("manager")[0].schoolName, "가 학교");
  assert.equal(grouped.get("manager")[0].newNote, "자료 재발송");
});

test("school tabs preserve filters and reject invalid exclusion selections", async () => {
  const schoolFilters = load("src/features/admin/school-filters.ts", {});
  const active = schoolFilters.cleanSchoolFilters({ province: "광주광역시", view: "active" });
  assert.equal(active.view, "active");
  assert.match(schoolFilters.schoolFiltersHref(active), /province=.*&view=active/);
  assert.equal(schoolFilters.cleanSchoolFilters({ view: "unknown" }).view, "all");

  const calls = [];
  const refreshed = [];
  const actions = load("src/app/admin/schools/exclusion-action.ts", {
    "next/cache": { revalidatePath(path) { refreshed.push(path); } },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => { calls.push({ name, args }); return { data: 1, error: null }; },
    }) } }) },
    "@/features/admin/school-filters": schoolFilters,
  });
  const schoolId = "22222222-2222-2222-2222-222222222222";
  assert.equal((await actions.setSchoolExclusion([schoolId], true)).changed, 1);
  assert.equal(calls[0].name, "set_school_exclusion");
  assert.equal(calls[0].args.p_excluded, true);
  assert.deepEqual(refreshed, ["/admin/schools", "/admin/members"]);
  assert.match((await actions.setSchoolExclusion([schoolId, schoolId], true)).error, /다시 선택/);
  assert.equal(calls.length, 1);
});

test("additional proposal tab preserves filters and validates selected schools", async () => {
  const schoolFilters = load("src/features/admin/school-filters.ts", {});
  const additional = schoolFilters.cleanSchoolFilters({ district: "북구", view: "additional" });
  assert.equal(additional.view, "additional");
  assert.match(schoolFilters.schoolFiltersHref(additional), /district=.*&view=additional/);
  const conditions = (view) => JSON.parse(JSON.stringify(schoolFilters.schoolViewConditions(view)));
  assert.deepEqual(conditions("all"), {
    empty: ["excluded_at", "additional_proposal_at"], present: [],
  });
  assert.deepEqual(conditions("active"), {
    empty: ["excluded_at", "additional_proposal_at"], present: ["last_activity_at"],
  });
  assert.deepEqual(conditions("additional"), {
    empty: [], present: ["additional_proposal_at"],
  });
  assert.deepEqual(conditions("excluded"), {
    empty: [], present: ["excluded_at"],
  });

  const calls = [];
  const actions = load("src/app/admin/schools/additional-proposal-action.ts", {
    "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => { calls.push({ name, args }); return { data: 1, error: null }; },
    }) } }) },
    "@/features/admin/school-filters": schoolFilters,
  });
  const schoolId = "22222222-2222-2222-2222-222222222222";
  assert.equal((await actions.setSchoolAdditionalProposal([schoolId], true)).changed, 1);
  assert.equal(calls[0].name, "set_school_additional_proposal");
  assert.equal(calls[0].args.p_enabled, true);
  assert.match((await actions.setSchoolAdditionalProposal([schoolId, schoolId], true)).error, /다시 선택/);
  assert.equal(calls.length, 1);
});

test("instructor hierarchy attributes hires to managers and preserves former recruiters", () => {
  const { buildInstructorHierarchy } = load("src/features/admin/instructor-hierarchy.ts", {});
  const accounts = [
    { id: "top", email: "top@example.com", name: "최고", role: "admin", requestedRole: "", createdAt: "" },
    { id: "middle", email: "middle@example.com", name: "중간", role: "instructor", requestedRole: "instructor", createdAt: "" },
    { id: "former", email: "former@example.com", name: "이전", role: "pending", requestedRole: "instructor", createdAt: "" },
  ];
  const teacher = (id, recruiter) => ({ id, name: id, email: null, phone: "01012345678", interview_date: "2026-11-01", hired_at: "2026-11-01T09:00:00+09:00", hired_by: recruiter });
  const result = buildInstructorHierarchy(accounts, [teacher("A", "middle"), teacher("B", "former"), teacher("C", "top"), teacher("D", null)]);
  assert.equal(result.topAdministrators.length, 1);
  assert.equal(result.middleManagers.length, 1);
  assert.deepEqual(Array.from(result.teachersByRecruiter.get("middle"), (row) => row.id), ["A"]);
  assert.deepEqual(Array.from(result.formerManagers, (row) => row.id), ["former"]);
  assert.deepEqual(Array.from(result.directHires, (row) => row.id), ["C"]);
  assert.deepEqual(Array.from(result.unattributedHires, (row) => row.id), ["D"]);
});

test("server guard rejects missing, invalid and ordinary users", async () => {
  for (const result of [
    { data: { user: null }, error: null },
    { data: { user: admin }, error: new Error("invalid session") },
    { data: { user: { app_metadata: {} } }, error: null },
  ]) {
    const { requireAdmin } = load("src/server/admin-auth.ts", {
      "server-only": {}, "react": { cache: (fn) => fn }, "next/navigation": { redirect },
      "../../lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => result } }) },
      "../../lib/supabase/admin-role": { isAdmin },
    });
    await assert.rejects(requireAdmin(), /REDIRECT:\/admin\/login/);
  }
});

test("sales guard accepts approved instructors but keeps ordinary accounts out", async () => {
  for (const role of ["instructor", "admin", "super_admin"]) {
    const user = { id: "staff", app_metadata: { role } };
    const { requireSalesStaff } = load("src/server/admin-auth.ts", {
      "server-only": {}, "react": { cache: (fn) => fn }, "next/navigation": { redirect },
      "../../lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user }, error: null }) } }) },
      "../../lib/supabase/admin-role": { isAdmin, isInterviewStaff, isSalesStaff },
    });
    assert.equal((await requireSalesStaff()).user.id, "staff");
  }
  const { requireSalesStaff } = load("src/server/admin-auth.ts", {
    "server-only": {}, "react": { cache: (fn) => fn }, "next/navigation": { redirect },
    "../../lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { app_metadata: { role: "candidate" } } }, error: null }) } }) },
    "../../lib/supabase/admin-role": { isAdmin, isInterviewStaff, isSalesStaff },
  });
  await assert.rejects(requireSalesStaff(), /REDIRECT:\/admin\/login/);
});

function actions(auth) {
  return load("src/app/admin/actions.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "../../../lib/supabase/server": { createClient: async () => ({ auth }) },
    "../../../lib/supabase/admin-role": { isAdmin, isInterviewStaff },
  });
}

function credentials() {
  const form = new FormData();
  form.set("email", " ADMIN@example.com ");
  form.set("password", "correct-password");
  return form;
}

test("valid administrator credentials return success for client navigation", async () => {
  const { loginAdmin } = actions({ signInWithPassword: async ({ email, password }) => {
    assert.equal(email, "admin@example.com");
    assert.equal(password, "correct-password");
    return { data: { user: admin, session: { access_token: "test-token" } }, error: null };
  } });
  const result = await loginAdmin({ error: "" }, credentials());
  assert.equal(result.success, true);
  assert.equal(result.error, "");
});

test("invalid credentials display an error without redirect", async () => {
  const { loginAdmin } = actions({ signInWithPassword: async () => ({ data: { user: null }, error: { message: "invalid" } }) });
  assert.equal((await loginAdmin({ error: "" }, credentials())).error, "이메일 또는 비밀번호가 올바르지 않습니다. (invalid_credentials)");
});

test("unconfirmed legacy instructor account shows the actual sign-in blocker", async () => {
  const { loginAdmin } = actions({ signInWithPassword: async () => ({ data: { user: null, session: null }, error: { code: "email_not_confirmed" } }) });
  const form = new FormData(); form.set("email", "teacher@example.com"); form.set("password", "correct-password");
  assert.match((await loginAdmin({ error: "" }, form)).error, /이메일 확인 상태/);
});

test("admin login exposes a safe Supabase code for non-password auth failures", async () => {
  const { loginAdmin } = actions({ signInWithPassword: async () => ({ data: { user: null, session: null }, error: { code: "email_provider_disabled" } }) });
  const form = new FormData(); form.set("email", "teacher@example.com"); form.set("password", "correct-password");
  assert.match((await loginAdmin({ error: "" }, form)).error, /email_provider_disabled/);
});

test("ordinary account login is signed out and denied", async () => {
  let signedOut = false;
  const { loginAdmin } = actions({
    signInWithPassword: async () => ({ data: { user: { app_metadata: {} }, session: { access_token: "test-token" } }, error: null }),
    signOut: async () => { signedOut = true; return { error: null }; },
  });
  assert.ok((await loginAdmin({ error: "" }, credentials())).error);
  assert.equal(signedOut, true);
});

test("logout redirects only after successfully ending session", async () => {
  const { logoutAdmin } = actions({ signOut: async () => ({ error: null }) });
  await assert.rejects(logoutAdmin(), /REDIRECT:\/admin\/login/);
  const failed = actions({ signOut: async () => ({ error: new Error("network") }) });
  await assert.rejects(failed.logoutAdmin(), /로그아웃에 실패/);
});

test("reservation listing reuses the validated session and queries scheduler.interviews", async () => {
  const calls = [];
  const rows = [{ id: "booking-id" }];
  const query = {
    from(table) { calls.push(table); return this; },
    select() { return this; },
    eq(field, value) { calls.push(`${field}=${value}`); return this; },
    is(field, value) { calls.push(`${field}=${value}`); return this; },
    order() { return this; },
    then(resolve) { resolve({ data: rows, error: null }); },
  };
  const { getInterviewReservations } = load("src/server/interviews.ts", {
    "server-only": {},
    "../../lib/supabase/admin-role": { isAdmin },
  });
  assert.equal(await getInterviewReservations({ schema(name) { calls.push(name); return query; } }, admin), rows);
  assert.deepEqual(calls, ["scheduler", "interviews", "owner_id=null"]);
});

test("middle manager reservation listing scopes reads to their own account", async () => {
  const owner = "69fb47c1-c94a-4b02-8cfd-717f7b2ace4a";
  const calls = [];
  const query = {
    from() { return this; }, select() { return this; }, order() { return this; },
    eq(field, value) { calls.push([field, value]); return this; },
    then(resolve) { resolve({ data: [], error: null }); },
  };
  const { getInterviewReservations } = load("src/server/interviews.ts", {
    "server-only": {},
    "../../lib/supabase/admin-role": { isAdmin },
  });
  assert.deepEqual(await getInterviewReservations({ schema: () => query }, { id: owner, app_metadata: { role: "instructor" } }), []);
  assert.deepEqual(calls, [["owner_id", owner]]);
});

test("proxy preserves refreshed cookies on allowed and denied requests without a login loop", async () => {
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-key";
  try {
    for (const [path, user, status] of [
      ["/admin", admin, 200], ["/admin", null, 307],
      ["/admin/sales/fax?job=00000000-0000-4000-8000-000000000001", null, 307],
      ["/admin/sales/fax?job=https://example.org", null, 307],
      ["/admin", { app_metadata: {} }, 307], ["/admin/login", null, 200],
      ["/admin", { app_metadata: { role: "instructor" } }, 200],
      ["/admin/sales", { app_metadata: { role: "instructor" } }, 200],
      ["/admin/sales/cards", { app_metadata: { role: "instructor" } }, 200],
      ["/admin/sales", { app_metadata: { role: "candidate" } }, 307],
      ["/admin/members", { app_metadata: { role: "instructor" } }, 307],
      ["/admin/signup", null, 200],
    ]) {
      const { proxy } = load("src/proxy.ts", {
        "next/server": { NextRequest, NextResponse }, "../lib/supabase/admin-role": { isAdmin, isInterviewStaff },
        "@supabase/ssr": { createServerClient: (_url, _key, { cookies }) => ({
          auth: { getUser: async () => {
            cookies.setAll([{ name: "sb-session", value: "refreshed", options: { path: "/", sameSite: "lax" } }]);
            return { data: { user }, error: null };
          } },
        }) },
      });
      const result = await proxy(new NextRequest(`https://scheduler.example${path}`));
      assert.equal(result.status, status);
      assert.equal(result.cookies.get("sb-session").value, "refreshed");
      assert.equal(result.headers.get("Cache-Control"), "private, no-store");
      if (status === 307) assert.equal(result.headers.get("location"), "https://scheduler.example/admin/login" +
        (path.includes("job=0000") ? "?faxJob=00000000-0000-4000-8000-000000000001" : ""));
    }
  } finally {
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = oldKey;
  }
});

test("instructor leave, resignation and return require confirmation and current role", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const target = { id, app_metadata: { role: "instructor", promotion_candidate_id: "7" }, user_metadata: { requested_role: "instructor" } };
  const writes = [];
  const { setInstructorAccess } = load("src/app/admin/members/actions.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ user: admin }) },
    "../../../../lib/supabase/service": { createServiceClient: () => ({ auth: { admin: {
      getUserById: async () => ({ data: { user: target }, error: null }),
      updateUserById: async (userId, attrs) => {
        assert.equal(userId, id);
        writes.push(attrs);
        Object.assign(target.app_metadata, attrs.app_metadata);
        return { error: null };
      },
    } } }) },
  });
  const form = new FormData();
  form.set("id", id);
  form.set("action", "leave");
  form.set("expectedRole", "instructor");
  await assert.rejects(setInstructorAccess(form), /result=invalid/);
  form.set("confirmed", "yes");
  await assert.rejects(setInstructorAccess(form), /result=on_leave/);
  assert.equal(writes[0].ban_duration, "876000h");
  form.set("action", "resign");
  await assert.rejects(setInstructorAccess(form), /result=invalid/);
  form.set("expectedRole", "on_leave");
  await assert.rejects(setInstructorAccess(form), /result=resigned/);
  assert.equal(target.app_metadata.resigned_by, admin.id);
  assert.ok(Date.parse(target.app_metadata.resigned_at));
  form.set("expectedRole", "resigned");
  for (const action of ["approve", "leave", "revoke", "resign"]) {
    form.set("action", action);
    await assert.rejects(setInstructorAccess(form), /result=invalid/);
  }
  form.set("action", "restore");
  await assert.rejects(setInstructorAccess(form), /result=restored/);
  assert.equal(writes.length, 3);
  assert.equal(writes[2].ban_duration, "none");
  assert.equal(target.app_metadata.role, "instructor");
  assert.equal(target.app_metadata.resigned_by, admin.id);
});

test("inactive instructors remain attributed without access or pending approval", () => {
  const { buildInstructorHierarchy } = load("src/features/admin/instructor-hierarchy.ts", {});
  const { isInterviewStaff, isSalesStaff } = load("lib/supabase/admin-role.ts", {});
  const accounts = ["on_leave", "resigned"].map(role => ({ role, id: role, requestedRole: "instructor" }));
  const hierarchy = buildInstructorHierarchy(accounts, accounts.map(({ id }) => ({ hired_by: id })));
  assert.equal(hierarchy.inactiveManagers.length, 2);
  assert.equal(hierarchy.requests.length + hierarchy.middleManagers.length + hierarchy.unattributedHires.length, 0);
  for (const account of accounts) {
    assert.equal(hierarchy.teachersByRecruiter.get(account.id).length, 1);
    assert.equal(isInterviewStaff({ app_metadata: account }), false);
    assert.equal(isSalesStaff({ app_metadata: account }), false);
  }
});

test("school transfer requires review and forwards only the selected schools to the admin RPC", async () => {
  const calls = [];
  const { transferSchools } = load("src/app/admin/members/transfer-action.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: (schema) => ({
      rpc: async (name, args) => { calls.push({ schema, name, args }); return { data: "receipt" }; },
    }) } }) },
  });
  const form = new FormData();
  const school = "00000000-0000-4000-8000-000000000003";
  form.set("from", "00000000-0000-4000-8000-000000000001");
  form.set("to", "00000000-0000-4000-8000-000000000002");
  form.set("reason", " 퇴사 ");
  form.set("school", school);
  await assert.rejects(transferSchools(form), /result=invalid/);
  form.set("confirm", "yes");
  form.append("school", school);
  await assert.rejects(transferSchools(form), /result=invalid/);
  assert.equal(calls.length, 0);
  form.set("school", school);
  await assert.rejects(transferSchools(form), /transfers\?id=receipt/);
  assert.equal(calls[0].schema, "scheduler");
  assert.equal(calls[0].name, "transfer_schools");
  assert.deepEqual(Array.from(calls[0].args.p_school_ids), [school]);
  assert.equal(calls[0].args.p_reason, "퇴사");
});

test("sales transfer sends the reviewed organization IDs to the administrator RPC", async () => {
  const calls = [];
  const { transferSales } = load("src/app/admin/members/transfer-action.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => { calls.push({ name, args }); return { data: "result" }; },
    }) } }) },
  });
  const form = new FormData();
  form.set("from", "00000000-0000-4000-8000-000000000001");
  form.set("to", "00000000-0000-4000-8000-000000000002");
  form.set("reason", "퇴사");
  form.set("confirm", "yes");
  form.set("school", "00000000-0000-4000-8000-000000000003");
  await assert.rejects(transferSales(form), /result=invalid/);
  assert.equal(calls.length, 0);
  form.set("sales", "00000000-0000-4000-8000-000000000004");
  await assert.rejects(transferSales(form), /transfers\?id=result/);
  assert.equal(calls[0].name, "transfer_sales_organizations");
  assert.deepEqual(Array.from(calls[0].args.p_organization_ids), [form.get("sales")]);
});

test("sales export identifies the current workspace owner after a transfer", () => {
  const { salesExportIdentities } = load("src/features/admin/sales-export.ts", {
    "./sales-organization-list": { organizationCategoryOptions: [], filterSalesOrganizationList: rows => rows },
    "./sales-follow-up": {},
  });
  const [row] = salesExportIdentities([{ id: "org", created_by: "original",
    sales_workspaces: { owner_user_id: "recipient" } }], [], {});
  assert.equal(row.ownerId, "recipient");
});

test("sales merge requires a separate confirmation, both choices and the preview version", async () => {
  const calls = [];
  const pair = { version: "a".repeat(32) };
  const { previewSales, mergeSales } = load("src/app/admin/members/transfer-action.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: name === "preview_sales_conflicts" ? [pair] : "receipt" };
      },
    }) } }) },
  });
  const form = new FormData();
  ["from","to","source","target"].forEach((name, i) => form.set(name, "00000000-0000-4000-8000-00000000000" + i));
  assert.equal((await previewSales(form.get("from"), form.get("to"), [form.get("source")]))[0], pair);
  form.set("reason", "퇴사");
  form.set("version", pair.version);
  form.set("status", "target");
  form.set("schedule", "source");
  await assert.rejects(mergeSales(form), /result=invalid/);
  form.set("confirmMerge", "yes");
  form.set("status", "");
  await assert.rejects(mergeSales(form), /result=invalid/);
  assert.equal(calls.length, 1);
  form.set("status", "target");
  await assert.rejects(mergeSales(form), /transfers\?id=receipt/);
  assert.equal(calls[1].name, "merge_sales_pair");
  assert.equal(calls[1].args.p_target, form.get("target"));
  assert.equal(calls[1].args.p_version, pair.version);
});

test("transfer details distinguish current ownership, later changes and unavailable checks", async () => {
  const row = { id: "receipt", transferred_at: "2026-12-12T00:00:00Z", status: "completed", item_count: 2 };
  let report = { expected: 2, recorded: 2, matched: 2, changed: 0, missing: 0, merged: 1, active: true };
  const db = {
    from: table => ({ select: () => ({ eq: () => table === "work_transfers" ? { data: [row] } :
      { order: () => ({ order: () => ({ range: () => ({ data: [], count: 2 }) }) }) } }) }),
    rpc: async (name, args) => {
      assert.equal(name, "verify_work_transfer");
      assert.equal(args.p_id, row.id);
      return report ? { data: report } : { error: true };
    },
  };
  const { default: Page } = load("src/app/admin/members/transfers/page.tsx", {
    "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => db } }) },
  });
  const render = async () => renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ id: row.id }) }));
  assert.match(await render(), /인수자와 모두 일치/);
  report = { ...report, matched: 1, changed: 1 };
  assert.match(await render(), /확인 필요/);
  report = { ...report, matched: 2, changed: 0, active: false };
  assert.match(await render(), /비활성 또는 접근 제한/);
  report = null;
  assert.match(await render(), /현재 배정을 확인할 수 없습니다/);
  row.status = "failed";
  assert.doesNotMatch(await render(), /현재 배정/);
});

test("interview handover checks confirmation and sends only the displayed reservation and slot", async () => {
  const calls = [];
  const { previewInterviews, transferInterviews } = load("src/app/admin/members/transfer-action.ts", {
    "next/navigation": { redirect }, "next/cache": { revalidatePath() {} },
    "@/server/admin-auth": { requireAdmin: async () => ({ supabase: { schema: () => ({
      rpc: async (name, args) => {
        calls.push({ name, args });
        return { data: name === "preview_interview_transfer" ? [] : "receipt" };
      },
    }) } }) },
  });
  const from = "00000000-0000-4000-8000-000000000001";
  const to = "00000000-0000-4000-8000-000000000002";
  assert.equal(await previewInterviews(from, from), null);
  await previewInterviews(from, to);
  const form = new FormData();
  const booking = "9007199254740993|2099-01-01|10:00";
  for (const [name, value] of Object.entries({ from, to, booking, reason: "퇴사" })) form.set(name, value);
  await assert.rejects(transferInterviews(form), /result=invalid/);
  form.set("confirm", "yes");
  form.append("booking", booking);
  await assert.rejects(transferInterviews(form), /result=invalid/);
  form.set("booking", booking);
  await assert.rejects(transferInterviews(form), /transfers\?id=receipt/);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].name, "transfer_interviews");
  assert.deepEqual({ ...calls[1].args.p_selection[0] }, { id: "9007199254740993", date: "2099-01-01", time: "10:00" });
});

test("performance report uses the admin session, validates the period and separates workload", async () => {
  let checks = 0;
  let failed = false;
  const calls = [];
  const { default: Page } = load("src/app/admin/members/performance/page.tsx", {
    "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" },
    "@/features/booking/dates": { isBookingDate: bookingDates.isBookingDate, koreaToday: () => "2026-12-12" },
    "@/server/admin-auth": { requireAdmin: async () => {
      checks++;
      return { supabase: { schema: () => ({ rpc: async (name, args) => {
        calls.push({ name, args });
        if (failed) return { error: true };
        return { data: { trackingStart: "2026-12-12T01:00:00Z", rows: [
          { id: "former", role: "resigned", name: "이전 담당", counts: { visit: 17, sent: 4 } },
          { id: "active", role: "instructor", name: "신규 담당", counts: { received: 4, organizations: 4 } },
        ] } };
      } }) } };
    } },
  });
  const render = async params => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(params) }));
  const markup = await render({ start: "2026-01-01", member: "former" });
  assert.equal(checks, 1);
  assert.equal(calls[0].name, "instructor_performance");
  assert.deepEqual({ ...calls[0].args }, { p_start: "2026-01-01", p_end: null });
  assert.match(markup, /퇴사/);
  assert.match(markup, />17<\/td>/);
  assert.match(markup, /현재 담당 업무/);
  assert.doesNotMatch(markup, /<tfoot/);
  assert.match(await render({}), /<tfoot/);
  assert.match(await render({ start: "2026-03-01", end: "2026-02-01" }), /유효한 기간/);
  failed = true;
  assert.match(await render({}), /실적을 불러오지 못했습니다/);
});

test("Naver SMTP checks only the official account and never sends mail", async (t) => {
  let closed = 0;
  let failure;
  const { verifyNaver } = load("src/server/naver-smtp.ts", {
    "@/features/admin/mail-template": load("src/features/admin/mail-template.ts", {}),
    "server-only": {},
    nodemailer: { createTransport(options) {
      assert.equal(options.host, "smtp.naver.com");
      assert.equal(options.port, 465);
      assert.equal(options.secure, true);
      assert.equal(options.tls.rejectUnauthorized, true);
      assert.equal(options.auth.user, "raccoon08");
      return { async verify() { if (failure) throw failure; }, close() { closed++; } };
    } },
  });
  for (const key of ["NAVER_MAIL_USER", "NAVER_MAIL_PASSWORD"]) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  process.env.NAVER_MAIL_USER = "other@example.com";
  process.env.NAVER_MAIL_PASSWORD = "";
  assert.equal(await verifyNaver(), "missing");
  process.env.NAVER_MAIL_PASSWORD = "test-only";
  assert.equal(await verifyNaver(), "mismatch");
  assert.equal(closed, 0);
  process.env.NAVER_MAIL_USER = "raccoon08@naver.com";
  assert.equal(await verifyNaver(), "verified");
  failure = { code: "EAUTH" };
  assert.equal(await verifyNaver(), "rejected");
  failure = { code: "ETIMEDOUT" };
  assert.equal(await verifyNaver(), "unreachable");
  assert.equal(closed, 3);
});

test("recipient review requires admin and withholds approval controls for blocked addresses", async () => {
  let checks = 0;
  const query = {
    order() { return this; },
    range(start, end) {
      assert.equal(start, 0);
      assert.equal(end, 24);
      return { count: 2, data: [
        { revision: "first", kind: "school", organization_id: "school", organization: "학교", email: "a@example.org", state: "pending" },
        { revision: "second", kind: "sales", organization_id: "org", organization: "기관", email: "bad", state: "pending", blocked: "invalid" },
      ] };
    },
  };
  const { default: Page } = load("src/app/admin/proposals/recipients/page.tsx", {
    "./pending": { default: () => null },
    "next/cache": {},
    "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" }, "next/navigation": {},
    "@/server/admin-auth": { requireAdmin: async () => {
      checks++;
      return { supabase: { schema: () => ({ rpc: () => query }) } };
    } },
  });
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ state: "all" }) }));
  assert.equal(checks, 1);
  assert.equal(html.match(/value="approved"/g)?.length, 1);
  assert.match(html, /이메일 형식을 확인하세요/);
});

test("proposal mail uses one approved envelope address and a server-only PDF", async (t) => {
  const { default: mailer } = await import("nodemailer");
  const transport = mailer.createTransport({ streamTransport: true, buffer: true });
  let message, outgoing;
  const { submitProposal } = load("src/server/naver-smtp.ts", {
    "@/features/admin/mail-template": load("src/features/admin/mail-template.ts", {}),
    "server-only": {},
    nodemailer: { createTransport() {
      return { async sendMail(options) {
        assert.equal(options.from.name, "김경희");
        outgoing = options;
        message = await transport.sendMail(options);
        return { accepted: message.envelope.to };
      }, close() {} };
    } },
  });
  for (const key of ["NAVER_MAIL_USER", "NAVER_MAIL_PASSWORD"]) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  process.env.NAVER_MAIL_USER = "raccoon08@naver.com";
  process.env.NAVER_MAIL_PASSWORD = "test-only";
  const pdf = Buffer.from("%PDF-1.4\nexample\n%%EOF");
  assert.equal(await submitProposal("one@example.org", { subject: "제안서\r\nBcc: other@example.org", body: "Test personalized body" }, [{ title: "제안서", content: pdf }]), "accepted");
  assert.equal(message.envelope.from, "raccoon08@naver.com");
  assert.equal(message.envelope.to.join(","), "one@example.org");
  const raw = message.message.toString();
  assert.match(raw, /^Reply-To: raccoon08@naver.com/im);
  assert.doesNotMatch(raw, /^(Bcc|Cc):/im);
  assert.match(raw, /Test personalized body/);
  assert.match(raw, /Content-Type: application\/pdf/);
  assert.ok(raw.includes(pdf.toString("base64")));
  const intro = Buffer.from("%PDF-1.4 intro");
  assert.equal(await submitProposal("one@example.org", { subject: "캠프", body: "안내" }, [
    { title: "캠프", content: pdf }, { title: "소개서", content: intro },
  ]), "accepted");
  const multi = message.message.toString();
  assert.equal(message.envelope.to.join(","), "one@example.org");
  assert.equal(multi.match(/Content-Type: application\/pdf/g)?.length, 2);
  assert.ok(multi.includes(pdf.toString("base64")));
  assert.ok(multi.includes(intro.toString("base64")));
  assert.equal(outgoing.html, undefined);
  const card = Buffer.from([255,216,255,224,0,1,255,217]).toString("base64");
  await submitProposal("one@example.org", { subject:"교육", body:"A & B\n<기관>" },
    [{ title:"캠프", content:pdf }], card);
  const inline = outgoing.attachments[1];
  assert.equal(inline.contentDisposition, "inline");
  assert.equal(inline.content.toString("base64"), card);
  assert.ok(outgoing.html.startsWith("A &amp; B<br>&lt;기관&gt;"));
  assert.ok(outgoing.html.includes('src="cid:' + inline.cid + '"'));
  const signed = message.message.toString();
  assert.ok(signed.includes("Content-ID: <"+inline.cid+">"));
  assert.match(signed, /Content-Type: multipart\/related/i);
  assert.match(signed, /Content-Type: text\/plain/i);
  assert.match(signed, /Content-Type: image\/jpeg/i);
  assert.ok(signed.includes(pdf.toString("base64")));
});

test("proposal badge links to pending reviews only for admins with outstanding work", () => {
  const base = { "react/jsx-runtime": jsxRuntime, "next/link": { default: "a" } };
  const badge = load("src/features/admin/components/approval-badge.tsx", {
    ...base, react: { useState: value => [value], useEffect() {} },
    "../../../../lib/supabase/client": {},
  });
  const { AdminNavigation } = load("src/features/admin/components/admin-navigation.tsx", {
    ...base, "./approval-badge": badge, "@/app/admin/actions": {}, "next/navigation": { usePathname: () => "/admin" },
  });
  const html = (role, pending) => renderToStaticMarkup(AdminNavigation({ role, pending }));
  assert.match(html("admin", 3), /수신 이메일 승인 대기 3건/);
  assert.match(html("super_admin", 2), /href="\/admin\/proposals\/recipients"/);
  assert.doesNotMatch(html("instructor", 3), /승인 대기|제안서 관리/);
  assert.doesNotMatch(html("admin", 0), /승인 대기/);
});

test("mixed contact statuses are displayed separately from approved sending choices", async () => {
  const data = {
    statuses: ["pending","approved","rejected","blocked"].map(state => ({ state, id: state, email: state + "@example.org" })),
    templates: [{ name: "test" }], files: [{ id: "pdf" }], recipients: [{ revision: "ok" }],
  };
  const { ProposalSend } = load("src/features/admin/components/proposal-send.tsx", {
    "@/features/admin/proposal-size": load("src/features/admin/proposal-size.ts", {}),
    "next/link": { default: "a" }, "next/cache": {},
    "../mail-template": load("src/features/admin/mail-template.ts", {}),
    "react/jsx-runtime": jsxRuntime, "../../../../lib/supabase/service": {}, "@/server/naver-smtp": {},
    "@/server/admin-auth": { requireSalesStaff: async () => ({
      user: { id: "teacher" }, supabase: { schema: () => ({ rpc: async () => ({ data }) }) },
    }) },
    "./proposal-form": { ProposalForm: ({ choices }) => {
      assert.equal(choices.statuses, undefined);
      assert.equal(choices.recipients.length, 1);
      return "발송 양식";
    } },
  });
  const html = renderToStaticMarkup(await ProposalSend({ kind: "sales", org: "org" }));
  for (const label of ["승인 대기 중","승인 완료 · 제안서 발송 가능","반려","승인 불가","발송 양식"]) assert.ok(html.includes(label));
});

test("proposal personalization handles missing names and replaces each variable exactly once per occurrence", () => {
  const { personalize, validTemplate } = load("src/features/admin/mail-template.ts", {});
  const template = { name: "안내", subject: "[{총국명}] {기관명} {제안서명}", body: "{담당자명}님\n{기관명} · {회신메일}" };
  assert.equal(validTemplate(template), true);
  assert.equal(validTemplate({ ...template, subject: "{기관}" }), false);
  assert.equal(validTemplate({ ...template, subject: "제목\nCc: bad" }), false);
  const message = personalize(template, { organization: "서울초", title: "AI\r\n{기관명}", contact: null, address: "reply@example.org" });
  assert.equal(message.subject, "[김경희총국] 서울초 AI {기관명}");
  assert.equal(message.body, "담당자님\n서울초 · reply@example.org");
});

test("default proposal uses the company in the subject, greeting and signature", () => {
  const { personalize, validTemplate } = load("src/features/admin/mail-template.ts", {});
  const sql = readFileSync(new URL("../supabase/proposal-templates.sql", import.meta.url), "utf8");
  const [, subject, body] = sql.match(/'교육 프로그램 제안','([^']+)',\s*'([^']+)'/);
  const template = { name: "기본", subject, body };
  assert.ok(validTemplate(template));
  const mail = personalize(template, { organization: "서울행복초등학교", contact: "이은지", title: "AI미래 직업 캠프", address: "reply@example.org" });
  assert.equal(mail.subject, "[와이즈교육] 서울행복초등학교 교육 프로그램 안내 · AI미래 직업 캠프");
  assert.ok(mail.body.startsWith("안녕하세요. 이은지님.\n와이즈교육 김경희입니다."));
  assert.ok(mail.body.endsWith("감사합니다.\n와이즈교육 김경희 드림"));
  assert.doesNotMatch(mail.body, /총국/);
});

test("dispatch history limits instructors to one organization and protects original mail", async () => {
  let admin = false;
  const org = "00000000-0000-4000-8000-000000000003";
  const calls = [];
  const builder = {
    order() { return this; },
    range() {
      return { count: 1, data: [{ id: org, status: "accepted", started_at: "2026-12-12T12:00:00Z",
        mail_subject: "sample subject", mail_body: "private body", kind: "sales", logged: false }] };
    },
  };
  const { default: History } = load("src/app/admin/proposals/history/page.tsx", {
    "@/server/bounce-sync": {lastCollection: async () => null},
    "react/jsx-runtime": jsxRuntime, "next/link": {default: "a"}, "next/cache": {},
    "next/navigation": { redirect: url => { throw new Error(url); } },
    "../../../../../lib/supabase/admin-role": { isAdmin: () => admin },
    "@/server/admin-auth": { requireSalesStaff: async () => ({ user: {}, supabase: { schema: () => ({
      rpc: (name,args) => { calls.push([name,args.p_kind,args.p_org]); return builder; },
    }) } }) },
  });
  await assert.rejects(History({ searchParams: Promise.resolve({}) }), /admin\/sales/);
  const scoped = renderToStaticMarkup(await History({ searchParams: Promise.resolve({kind:"sales",org}) }));
  assert.deepEqual(calls[0], ["proposal_history","sales",org]);
  assert.match(scoped,/sample subject/);
  assert.doesNotMatch(scoped,/private body|활동 기록만 복구/);
  admin = true;
  const full = renderToStaticMarkup(await History({ searchParams: Promise.resolve({}) }));
  assert.match(full,/private body/);
  assert.match(full,/활동 기록만 복구/);
});

test("batch keeps one approved address across schools and sales and skips prior deliveries", () => {
  const { planBatch } = load("src/features/admin/proposal-batch.ts", {});
  const base = { kind: "school", email: "A@example.org", state: "approved", previous: ["other"] };
  const result = planBatch([
    { ...base, state: "pending" }, { ...base, state: "blocked" }, { ...base, state: "rejected" },
    base, { ...base, kind: "sales", email: " a@example.org " },
    { ...base, email: "b@example.org", previous: ["pdf"] },
  ], "pdf");
  assert.deepEqual(Array.from(result, r => r.reason), ["pending","blocked","rejected",null,"duplicate","previous"]);
});

test("batch PDF preview allows only listed proposals and keeps library access separate", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  let downloads = 0;
  const { GET } = load("src/app/admin/proposals/file/route.ts", {
    "next/server": {},
    "@/server/admin-auth": {
      requireAdmin: async () => { throw new Error("admin required"); },
      requireSalesStaff: async () => ({ supabase: { schema: () => ({
        rpc(name) {
          assert.equal(name, "proposal_batch_options");
          return { data: { files: [{ id }] } };
        },
      }) } }),
    },
    "../../../../../lib/supabase/service": { createServiceClient: () => ({ storage: {
      from(bucket) {
        assert.equal(bucket, "private-proposals");
        return { download(path) {
          downloads++;
          assert.equal(path, id + ".pdf");
          return { data: new Blob(["%PDF-test"]) };
        } };
      },
    } }) },
  });
  const request = query => GET(new Request("https://example.org/admin/proposals/file?" + query));
  await assert.rejects(request("id=" + id), /admin required/);
  assert.equal((await request("batch&id=" + id.slice(0,-1) + "2")).status, 404);
  assert.equal(downloads, 0);
  const response = await request("batch&id=" + id);
  assert.equal(response.headers.get("Content-Type"), "application/pdf");
  assert.match(response.headers.get("Content-Disposition"), /^inline/);
  assert.equal(response.headers.get("Content-Security-Policy"), "frame-ancestors 'self'");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(await response.text(), "%PDF-test");
});

test("batch draft follows the template and eligible recipient without changing delivery targets", () => {
  const state = [];
  let index;
  const { default: Batch } = load("src/app/admin/proposals/batch/batch.tsx", {
    "@/features/admin/components/mail-card": { MailCard: () => null, CardPicker: () => null },
    "@/features/admin/proposal-size": load("src/features/admin/proposal-size.ts", {}),
    "react/jsx-runtime": jsxRuntime,
    react: {
      useRef: () => ({}),
      useState(initial) {
        const key = index++;
        return [state[key] ?? initial, value => { state[key] = value; }];
      },
    },
    "@/features/admin/mail-template": load("src/features/admin/mail-template.ts", {}),
    "@/features/admin/proposal-batch": load("src/features/admin/proposal-batch.ts", {}),
    "@/features/admin/school-filters": load("src/features/admin/school-filters.ts", {}),
  });
  const options = {
    files: [{ id: "pdf", title: "진로 캠프" }, { id: "intro", title: "회사 소개" }],
    templates: ["첫", "둘"].map(name => ({ name, revision: name, subject: name+" {제안서명}", body: "{기관명} {담당자명}님" })),
    rows: ["a", "a", "b"].map((id,i) => ({
      revision: String(i), kind: "school", organization: "학교"+i, contact: i ? "김선생" : null,
      email: id+"@example.org", state: "approved", previous: [],
    })),
  };
  function render() {
    index = 0;
    return Batch({options, address: "sender@example.org"});
  }
  function controls(node) {
    if (Array.isArray(node)) return node.flatMap(controls);
    return node?.props ? [node.props, ...controls(node.props.children)] : [];
  }
  const html = () => renderToStaticMarkup(render());
  assert.match(html(), /첫 진로 캠프/);
  controls(render()).find(p => p.type === "checkbox").onChange({ target: { checked: true } });
  assert.match(html(), /첨부 PDF 2개/);
  assert.match(html(), /추가 · 회사 소개/);
  assert.match(html(), /첫 진로 캠프/);
  assert.match(html(), /\{기관명\} \{담당자명\}님/);
  controls(render()).find(p => p.value === "첫").onChange({target:{value:"둘"}});
  controls(render()).find(p => p.children === "검색 결과 중 발송 가능 전체 선택").onClick();
  assert.match(html(), /둘 진로 캠프/);
  assert.match(html(), /학교0 담당자님/);
  const picker = controls(render()).find(p => p.value === "0" && p.onChange);
  assert.equal(picker.children.length, 2);
  picker.onChange({target:{value:"2"}});
  assert.match(html(), /학교2 김선생님/);
  assert.match(html(), /발송 대상 2명/);
});

test("batch reserves one delivery only after validating every attachment", async () => {
  const data = {
    organization: "학교", recipients: [{ revision: "r", contact: null }],
    files: [{id:"main", title:"캠프"}, {id:"intro", title:"소개"}],
    templates: [{revision:"t", name:"메일", subject:"{제안서명}", body:"내용", card:"stored-card"}],
  };
  let invalid = true, large = false, reservations = 0, sent = 0;
  const db = {
    rpc(name, params) {
      reservations++;
      assert.equal(name, "reserve_batch_attachments");
      assert.equal(params.p_file, "main");
      assert.equal(params.p_extra_ids.join(), "intro");
      assert.equal(params.p_extra_titles.join(), "소개");
      return { data: "test@example.org" };
    },
    from() { return this; }, update() { return this; }, eq() { return this; },
    select() { return this; }, single() { return {}; },
  };
  const { sendBatchItem } = load("src/features/admin/components/proposal-send.tsx", {
    "@/features/admin/proposal-size": load("src/features/admin/proposal-size.ts", {}),
    "next/link": {}, "next/cache": {}, "./proposal-form": {}, "react/jsx-runtime": jsxRuntime,
    "../mail-template": load("src/features/admin/mail-template.ts", {}),
    "@/server/admin-auth": { requireSalesStaff: async () => ({
      user: { id:"actor" }, supabase: { schema: () => ({ rpc: () => ({data}) }) },
    }) },
    "../../../../lib/supabase/service": { createServiceClient: () => ({
      schema: () => db, storage: { from: () => ({ download: path => ({
        data: new Blob([invalid && path === "intro.pdf" ? "bad" : "%PDF-"+path, large ? new Uint8Array(8*1024*1024) : ""]),
      }) }) },
    }) },
    "@/server/naver-smtp": { mailConfiguration: () => "ready", submitProposal(email, message, files, card) {
      assert.equal(card, sent === 0 ? "stored-card" : "second-card");
      sent++;
      assert.equal(message.subject, "캠프");
      assert.equal(files.map(f => f.content.toString()).join(), "%PDF-main.pdf,%PDF-intro.pdf");
      return "accepted";
    } },
  });
  const form = new FormData();
  for (const [key,value] of Object.entries({kind:"school",org:"o",organization:"학교",recipient:"r",
    file:"main",title:"캠프",template:"t",confirm:"yes",extraFile:"intro",extraTitle:"소개"})) form.set(key,value);
  assert.equal(await sendBatchItem(form), "file");
  invalid = false;
  large = true;
  assert.equal(await sendBatchItem(form), "oversize");
  large = false;
  form.set("extraFile","main");
  assert.equal(await sendBatchItem(form), "changed");
  form.set("extraFile","intro");
  form.set("extraTitle","old");
  assert.equal(await sendBatchItem(form), "changed");
  assert.equal(reservations,0);
  form.set("extraTitle","소개");
  assert.equal(await sendBatchItem(form), "accepted");
  assert.equal(reservations,1);
  assert.equal(sent,1);
  form.set("cardSlot","card2");
  assert.equal(await sendBatchItem(form), "changed");
  data.templates[0].card2 = "second-card";
  assert.equal(await sendBatchItem(form), "accepted");
  form.set("cardSlot","custom");
  assert.equal(await sendBatchItem(form), "changed");
  assert.equal(sent,2);
});

test("proposal registration validates private uploads before publishing a library entry", async () => {
  let file, inserted, moved, removed;
  const storage = {
    createSignedUploadUrl(path, opts) {
      assert.equal(opts.upsert, false);
      return { data: { token: "upload-only" } };
    },
    download(path) { assert.equal(path, ticket.path); return { data: file }; },
    move(path, dest) { assert.equal(path, ticket.path); moved = dest; return {}; },
    remove(paths) { removed = paths[0]; },
  };
  const { prepareUpload, finishUpload } = load("src/app/admin/proposals/upload-actions.ts", {
    "@/features/admin/proposal-size": load("src/features/admin/proposal-size.ts", {}),
    "@/server/admin-auth": { requireAdmin: async () => ({
      user: {id:"admin"}, supabase: { schema: () => ({ from: () => ({
        insert(entry) { inserted = entry; return {}; },
      }) }) },
    }) },
    "../../../../lib/supabase/service": { createServiceClient: () => ({ storage: { from(bucket) {
      assert.equal(bucket, "private-proposals");
      return storage;
    } } }) },
  });
  const ticket = await prepareUpload();
  assert.equal(ticket.path, "incoming/admin/"+ticket.id+".pdf");
  assert.equal(await finishUpload("../wrong", "제목", ""), "invalid");
  const finish = () => finishUpload(ticket.id, "소개서", "");
  file = new Blob(["%PDF-1.7 truncated"], { type: "application/pdf" });
  assert.equal(await finish(), "invalid");
  assert.equal(removed, ticket.path);
  const pdf = n => new Blob(["%PDF-",new Uint8Array(n-10),"%%EOF"], {type:"application/pdf"});
  file = pdf(16*1024*1024+1);
  assert.equal(await finish(), "invalid");
  assert.equal(moved, undefined);
  file = pdf(16*1024*1024);
  assert.equal(await finish(), "uploaded");
  assert.equal(moved, ticket.id+".pdf");
  assert.equal(inserted.id, ticket.id);
});

test("a template defaults to its preferred available business card", () => {
  const { defaultCard } = load("src/features/admin/mail-template.ts", {});
  const first = { card: "first" };
  assert.equal(defaultCard(first), "card");
  assert.equal(defaultCard({ ...first, card2: "second" }), "card");
  assert.equal(defaultCard({ ...first, card2: "second", prefer_second: true }), "card2");
  assert.equal(defaultCard({ ...first, prefer_second: true }), "card");
  assert.equal(defaultCard({ card2: "second" }), "card2");
});

test("fax OCR keeps phone and mobile numbers separate", () => {
  const { extractFax } = load("src/features/admin/sales-card-ocr.ts", {});
  assert.equal(extractFax("Tel 062-123-4567 Fax: 062-123-4568"), "0621234568");
  assert.equal(extractFax("전화 02-2222-3333\n팩스 02-2222-4444"), "0222224444");
  assert.equal(extractFax("F. +82-62-123-4567"), "0621234567");
  assert.equal(extractFax("Mobile: 010-1234-5678\n02-123-4567"), "");
});

test("fax combines PDFs in selection order with an optional cover, never a login response", async () => {
  const lib = await import("pdf-lib");
  const files = new Map();
  for (const width of [410,520]) {
    const doc = await lib.PDFDocument.create();
    doc.addPage([width,650]);
    files.set(String(width), await doc.save());
  }
  const labels = [];
  const { buildFax } = load("src/app/admin/sales/fax/document.ts", {
    "./compress": load("src/app/admin/sales/fax/compress.ts",{"pdf-lib":lib}),
    "./recipient": load("src/app/admin/sales/fax/recipient.ts",{}),
    "pdf-lib": lib,
    __fetch: async url => {
      const bytes = files.get(new URL(url,"https://example.org").searchParams.get("id"));
      return bytes ? new Response(bytes,{headers:{"content-type":"application/pdf"}}) : new Response("login");
    },
    __document: { createElement: () => ({
      getContext: () => ({ fillRect(){},measureText(){return {width:100}}, fillText(label){labels.push(label);} }),
      toDataURL: () => "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+X8AAAAASUVORK5CYII=",
    }) },
  });
  const job = {id:"sample",organization:"테스트학교", number:"0621234567", created_at:new Date().toISOString(),
    files:[{id:"520",title:"제안"},{id:"410",title:"소개"}]};
  const {files:[file],pages} = await buildFax({...job,cover:true});
  assert.equal(pages,3);
  assert.ok(labels.includes("표지 포함 총 3쪽"));
  assert.equal(file.type,"application/pdf");
  const result=await lib.PDFDocument.load(await file.arrayBuffer());
  assert.deepEqual(result.getPages().slice(1).map(p=>p.getWidth()),[520,410]);
  assert.equal((await buildFax(job)).pages,2);
  await assert.rejects(buildFax({files:[{id:"missing"}]}),/권한/);
});

test("fax library picker preserves order, ignores unavailable IDs and caps the selection", () => {
  const { selectedProposals, ProposalPicker } = load("src/app/admin/sales/fax/proposals.tsx", {
    "react/jsx-runtime": jsxRuntime,
  });
  const files = ["a","b","c","d","e"].map(id=>({id,title:"제안서 "+id}));
  const ids = selectedProposals("b,removed,a,b,c,e,d",files);
  assert.deepEqual([...ids],["b","a","c","e"]);
  const html = renderToStaticMarkup(ProposalPicker({files,ids,select() {}}));
  assert.equal(html.match(/checked=""/g)?.length,4);
  assert.equal(html.match(/disabled=""/g)?.length,1);
  assert.match(html,/미리보기/);
});

test("fax start page searches destinations without losing PDFs and clears a previous recipient", () => {
  const state = [];
  let index = 0;
  const { StartFax } = load("src/app/admin/proposals/fax/start.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "@/features/admin/school-filters": {schoolLevels:["초등학교","중학교","고등학교"]},
    "../../sales/fax/proposals": {ProposalPicker: () => null},
    react: {useState(initial) {
      const key = index++;
      return [state[key] ?? initial, value => {state[key]=value;}];
    }},
  });
  const destinations = [
    {kind:"school", id:"s", name:"한빛초등학교", area:"광주"},
    {kind:"sales", id:"o", name:"미래센터", area:"전주"},
  ];
  function controls() {
    index = 0;
    function walk(node) {
      if (Array.isArray(node)) return node.flatMap(walk);
      return node?.props ? [node.props,...walk(node.props.children)] : [];
    }
    return walk(StartFax({files:[],destinations}));
  }
  const control = field => controls().find(field);
  control(p=>p.select).select(["b","a"]);
  control(p=>p.type==="search").onChange({target:{value:"광주"}});
  assert.equal(controls().filter(p=>p.type==="checkbox").length,1);
  control(p=>p.type==="checkbox").onChange({target:{checked:true}});
  assert.equal(control(p=>p.name==="kind").value,"school");
  assert.equal(control(p=>p.name==="files").value,"b,a");
  control(p=>p.type==="search").onChange({target:{value:"센터"}});
  assert.equal(control(p=>p.name==="kind").value,"");
  control(p=>p.type==="checkbox").onChange({target:{checked:true}});
  assert.equal(control(p=>p.name==="org").value,"o");
  assert.equal(control(p=>p.name==="files").value,"b,a");
});

test("school follow-up shows the shared fax number and saves fax contact independently of phone", async () => {
  const labels = load("src/features/admin/school-contact-labels.ts", {});
  const { SchoolFollowUpEditor } = load("src/features/admin/components/school-follow-up-dialog.tsx", {
    "react/jsx-runtime": jsxRuntime, "next/navigation": { useRouter: () => ({}) },
    react: { useState: v => [v], useTransition: () => [false] },
    "../school-contact-labels": labels, "@/app/admin/schools/follow-up-action": {},
  });
  const school = { id:"22222222-2222-4222-8222-222222222222", phone:"062-111-2222",
    province:"광주", district:"북구", school_fax:"0621234567", contact_method:"fax" };
  const html = renderToStaticMarkup(SchoolFollowUpEditor({ school, today:"2026-01-01" }));
  assert.match(html,/name="contact_fax"[^>]*value="0621234567"/);
  assert.match(html,/<option value="fax" selected="">팩스/);
  const calls = [];
  const { saveSchoolFollowUp } = load("src/app/admin/schools/follow-up-action.ts", {
    "next/cache": { revalidatePath() {} },
    "@/features/admin/school-filters": load("src/features/admin/school-filters.ts", {}),
    "@/server/admin-auth": { requireSalesStaff: async () => ({supabase:{schema:()=>({
      rpc(name,args) { calls.push({name,args}); return {data:true}; },
    })}}) },
  });
  const form = { schoolId:school.id, contactDate:"2026-01-01", updateDate:"2026-01-01",
    contactName:"", contactPhone:"010-1111-2222", contactEmail:"", previousFax:school.school_fax,
    contactFax:"062-555-1234", contactMethod:"fax", proposalStatus:"", reaction:"", newNote:"" };
  assert.equal((await saveSchoolFollowUp(form)).saved,true);
  assert.equal(calls[0].name,"record_school_follow_up_with_fax");
  assert.equal(calls[0].args.p_fax,"0625551234");
  assert.equal(calls[0].args.p_contact_method,"fax");
  assert.equal(calls[0].args.p_contact_phone,form.contactPhone);
  assert.equal((await saveSchoolFollowUp({...form,contactFax:"123"})).saved,false);
  assert.equal(calls.length,1);
  assert.equal((await saveSchoolFollowUp({...form,contactFax:"",contactMethod:"call"})).saved,true);
  assert.equal(calls[1].args.p_fax,"");
});

test("fax Drive checks explicit folder permissions and never falls back to root on denial", async()=>{
  const calls=[];
  const folder={id:"abc",name:"자료",mimeType:"application/vnd.google-apps.folder",capabilities:{canAddChildren:true}};
  const {resolveFolder}=load("src/server/drive-folder.ts",{
    __fetch:async(url,opts)=>{
      calls.push(opts.method);
      return url.includes("/abc?") ? Response.json(folder) : new Response("{}",{status:404});
    }
  });
  const result=await resolveFolder("test","https://drive.google.com/drive/u/0/folders/abc?usp=sharing");
  assert.equal(result.id,"abc");
  await assert.rejects(resolveFolder("test","https://drive.google.com/drive/folders/hidden"),/접근/);
  folder.capabilities.canAddChildren=false;
  await assert.rejects(resolveFolder("test","https://drive.google.com/drive/folders/abc"),/추가/);
  assert.deepEqual(calls,["GET","GET","GET"]);
});

test("fax Drive creates a named folder only when absent and refuses ambiguous names",async()=>{
  const files=[];
  const {resolveFolder}=load("src/server/drive-folder.ts",{__fetch:async(url,opts)=>{
    if(opts.method==="GET") return Response.json({files});
    const body=JSON.parse(opts.body);
    assert.deepEqual(body.parents,["root"]);
    const folder={...body,id:"new",capabilities:{canAddChildren:true}};
    files.push(folder);
    return Response.json(folder);
  }});
  assert.equal((await resolveFolder("test","팩스 발송")).id,"new");
  assert.equal((await resolveFolder("test","팩스 발송")).id,"new");
  assert.equal(files.length,1);
  files.push({...files[0],id:"other"});
  await assert.rejects(resolveFolder("test","팩스 발송"),/여러 개/);
});

test("fax Drive OAuth works without an opener and only confirms a complete upload in the chosen folder", async()=>{
  const origin="https://example.org";
  const user={id:"staff"};
  const id=crypto.randomUUID();
  const config={calendarConfig:()=>({origin,clientId:"test",redirectUri:origin+"/admin/google/callback"}),
    googleToken:async()=>({scope:"https://www.googleapis.com/auth/drive.file",access_token:"secret"}),
    encryptToken:s=>Buffer.from(s).toString("base64url"),decryptToken:s=>Buffer.from(s,"base64url").toString()};
  const auth={requireSalesStaff:async()=>({user})};
  const drive=load("src/server/fax-drive.ts",{"server-only":{},"next/server":{NextResponse},"./admin-auth":auth,"./google-calendar":config});
  let parent="chosen";
  const route=load("src/app/admin/google/drive/route.ts",{
    "node:crypto":crypto,"next/server":{NextResponse},"@/server/admin-auth":auth,"@/server/google-calendar":config,
    "@/server/fax-drive":drive,"@/server/drive-folder":load("src/server/drive-folder.ts",{}),
    __fetch:async(url,opts)=>{
      if(opts.method==="POST"){
        assert.deepEqual(JSON.parse(opts.body).parents,["chosen"]);
        return new Response(null,{headers:{location:"https://www.googleapis.com/upload/test"}});
      }
      if(opts.headers["Content-Range"]==="bytes 0-3145727/4000000")
        return new Response(null,{status:308,headers:{range:"bytes=0-3145727"}});
      assert.equal(opts.headers["Content-Range"],"bytes 3145728-3999999/4000000");
      return Response.json({id:"pdf",size:"4000000",parents:[parent]});
    }
  });
  const path=origin+"/admin/google/drive";
  const login=await route.GET(new NextRequest(path+"?id="+id));
  const state=new URL(login.headers.get("location")).searchParams.get("state");
  const callback=new NextRequest(origin+"/admin/google/callback?code=mock&state="+state);
  callback.cookies.set("fax_oauth_"+id,login.cookies.get("fax_oauth_"+id).value);
  const done=await drive.driveCallback(callback,state);
  assert.doesNotMatch(await done.text(),/secret|opener/);
  const cookie=done.cookies.get("fax_drive_"+id);
  assert.ok(cookie.httpOnly);
  async function post(action,body,headers={}) {
    const req=new NextRequest(path+"?action="+action,{method:"POST",headers:{origin,"x-fax-id":id,...headers},body});
    req.cookies.set(cookie.name,cookie.value);
    return (await route.POST(req)).json();
  }
  const {session}=await post("start",JSON.stringify({folder:"chosen",name:"test.pdf",size:4000000}));
  const chunk=offset=>post("chunk",new Uint8Array(offset?854272:3145728),{"x-fax-session":session,"x-fax-offset":String(offset)});
  assert.equal((await chunk(0)).next,3145728);
  assert.equal((await chunk(3145728)).file,"pdf");
  parent="wrong";
  assert.match((await chunk(3145728)).error,/위치/);
});

test("Drive setup guidance identifies the disabled Google Cloud project",async()=>{
  const {checkDrive}=load("src/server/drive-folder.ts",{});
  const response=Response.json({error:{details:[{reason:"SERVICE_DISABLED",metadata:{consumer:"projects/123456"}}]}},{status:403});
  await assert.rejects(checkDrive(response),/Google Drive API.*프로젝트 번호 123456/);
});

test("Drive picker verifies permissions before saving the authenticated staff member's default", async()=>{
  const origin="https://example.org",user={id:"staff"},id=crypto.randomUUID();
  const config={calendarConfig:()=>({origin,clientId:"12345-test",redirectUri:origin+"/admin/google/callback"}),
    googleToken:async()=>({scope:"https://www.googleapis.com/auth/drive.file",access_token:"mock"}),
    encryptToken:s=>Buffer.from(s).toString("base64url"),decryptToken:s=>Buffer.from(s,"base64url").toString()};
  const auth={requireSalesStaff:async()=>({user})};
  const drive=load("src/server/fax-drive.ts",{"server-only":{},"next/server":{NextResponse},"./admin-auth":auth,"./google-calendar":config});
  let writable=false;
  const saved=[];
  const folder=load("src/server/drive-folder.ts",{__fetch:async()=>Response.json({
    id:"chosen",name:"학교 자료",mimeType:"application/vnd.google-apps.folder",permissions:[{type:"anyone",role:"writer"}],
    capabilities:{canAddChildren:writable}
  })});
  const route=load("src/app/admin/google/drive/route.ts",{
    "node:crypto":crypto,"next/server":{NextResponse},"@/server/admin-auth":auth,"@/server/google-calendar":config,
    "@/server/fax-drive":drive,"@/server/drive-folder":folder,
    "../../../../../lib/supabase/service":{createServiceClient:()=>({schema:()=>({from:()=>({
      upsert:async row=>{saved.push(row);return {error:null};}
    })})})}
  });
  const path=origin+"/admin/google/drive";
  async function login(pick) {
    const start=await route.GET(new NextRequest(path+"?id="+id+"&picker="+pick));
    const state=new URL(start.headers.get("location")).searchParams.get("state");
    const callback=new NextRequest(origin+"/admin/google/callback?code=mock&state="+state);
    callback.cookies.set("fax_oauth_"+id,start.cookies.get("fax_oauth_"+id).value);
    return (await drive.driveCallback(callback,state)).cookies.get("fax_drive_"+id);
  }
  let cookie=await login(0);
  async function post(action) {
    const req=new NextRequest(path+"?action="+action,{method:"POST",headers:{origin,"x-fax-id":id},body:JSON.stringify({id:"chosen",owner_id:"other"})});
    req.cookies.set(cookie.name,cookie.value);
    return route.POST(req);
  }
  assert.equal((await post("picker")).status,400);
  cookie=await login(1);
  const setup=await post("picker");
  assert.match(setup.headers.get("cache-control"),/no-store/);
  assert.equal((await setup.json()).appId,"12345");
  assert.equal((await post("choose")).status,400);
  assert.equal(saved.length,0);
  writable=true;
  assert.equal((await post("choose")).status,200);
  assert.deepEqual({...saved[0]},{owner_id:"staff",folder_id:"chosen",folder_name:"학교 자료",link_editable:true});
});

test("Google Picker accepts folders only and disposes the dialog on selection or cancel",async()=>{
  let disposed=0;
  let action="picked";
  const calls=[];
  class Picker {
    setIncludeFolders(){return this;}
    setSelectFolderEnabled(value){calls.push(value);return this;}
    setMimeTypes(value){calls.push(value);return this;}
    setMode(){return this;}
    setAppId(value){calls.push(value);return this;}
    setOAuthToken(){return this;}
    setOrigin(){return this;}
    setLocale(){return this;}
    setTitle(){return this;}
    addView(){return this;}
    setCallback(cb){this.callback=cb;return this;}
    build(){return this;}
    setVisible(){this.callback({action,docs:[{id:"folder_A"}]});}
    dispose(){disposed++;}
  }
  const picker={DocsView:Picker,PickerBuilder:Picker,ViewId:{FOLDERS:"folders"},DocsViewMode:{LIST:"list"},Action:{PICKED:"picked",CANCEL:"cancel"}};
  const exports={};
  const code=ts.transpileModule(readFileSync(new URL("../src/app/admin/sales/fax/picker.ts",import.meta.url),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  vm.runInNewContext(code,{exports,window:{google:{picker},location:{origin:"https://example.org"}}});
  const pick=()=>exports.pickFolder({appId:"123",token:"mock"},new AbortController().signal);
  assert.equal(await pick(),"folder_A");
  assert.deepEqual(calls,[true,"application/vnd.google-apps.folder","123"]);
  action="cancel";
  await assert.rejects(pick(),/취소/);
  assert.equal(disposed,2);
});

test("fax queue preserves list and proposal order across reload and isolates retries",()=>{
  const {restore,startBatch,pending}=load("src/app/admin/proposals/fax/queue.ts",{});
  const batch=startBatch(["c","a","b","d"].map(id=>({kind:"school",id})),["second","first"],2,{id:"x",name:"팩스"});
  batch.items[0].status="저장 완료";
  batch.items[0].links=["https://drive.google.com/file/d/ok/view"];
  batch.items[2].status="실패";
  batch.items[3].status="건너뜀";
  const saved=restore(JSON.stringify(batch));
  assert.equal(saved.current,2);
  assert.deepEqual(Array.from(saved.items,r=>r.key),["schoolc","schoola","schoolb","schoold"]);
  assert.deepEqual([...saved.ids],["second","first"]);
  assert.deepEqual([...pending(saved)],[1,2]);
  assert.deepEqual([...pending(saved,true)],[2]);
  assert.equal(restore("invalid"),null);
  saved.items[0].links=["javascript:alert(1)"];
  assert.equal(restore(JSON.stringify(saved)),null);
});

test("fax queue only prepares a job for the selected organization and current number",async()=>{
  let number="0621111111";
  const {prepareSchool}=load("src/app/admin/proposals/fax/prepare.ts",{
    "@/server/admin-auth":{requireAdmin:async()=>({supabase:{schema:()=>({rpc:async(name,args)=>{
      if(name==="prepare_fax") {
        assert.equal(args.p_recipient,"담당자");
        assert.equal(args.p_files.join(","),"b,a");
        return {data:"job"};
      }
      return {data:{job:{organization:"학교",number}}};
    }})}})}
  });
  const prepare=()=>prepareSchool({name:"학교",fax:"0621111111",id:"s",kind:"school"},["b","a"]," 담당자 ",true);
  assert.equal((await prepare()).number,number);
  number="0622222222";
  assert.equal(await prepare(),null);
});

test("Naver return binds recipient, original subject and KST, ignoring attached originals", async () => {
  const { parseBounce, noticePart } = load("src/server/bounce-parser.ts", {"html-to-text":await import("html-to-text")});
  const subject = "[네이버 메일] abc@example.com으로 메일 발송이 실패되었습니다.";
  const html = "<p>보낸 시간: 2026-12-28 PM 06:24 (GMT +09:00)</p>받는 사람 주소: <a href='mailto:abc@example.com'>abc@example.com</a><br>메일 제목: 학교 교육 · 안내<br>실패 사유: 주소 오류<br>사유 원문: 550 5.1.1 No such user.";
  const args = parseBounce(subject,html,true);
  assert.equal(args.p_sent,"2026-12-28T09:24:00.000Z");
  assert.equal(args.p_reason,"invalid");
  assert.equal(args.p_subject,"학교 교육 · 안내");
  assert.equal(parseBounce(subject,html.replace("550 5.1.1","452 4.2.2"),true).p_reason,"review");
  assert.equal(parseBounce(subject.replace("abc","bad"),html,true),undefined);
  assert.equal(noticePart({type:"multipart/mixed",childNodes:[
    {type:"message/rfc822",childNodes:[{type:"text/html",part:"1.1"}]},
    {type:"text/html",part:"2"}
  ]}).part,"2");
});

test("bounce sync uses read-only IMAP, advances past committed messages only and leaves attachments untouched", async () => {
  const env = process.env.NAVER_MAIL_PASSWORD;
  process.env.NAVER_MAIL_PASSWORD = "test";
  try {
    let state;
    const db = {
      from:()=>db, select:()=>db, eq:()=>db,
      single:async()=>({data:{validity:"1",last_uid:2}}),
      update:value=>{state=value;return db;}, is:async()=>({}),
      rpc:async()=>({data:"matched"}),
    };
    class ImapFlow {
      on() {} close() {} async connect() {}
      async mailboxOpen(name,options) { assert.equal(name,"INBOX");assert.equal(options.readOnly,true);return {uidValidity:1n}; }
      async search() {return [2,3,4];}
      async fetchOne(uid) {
        if(uid==="4") throw new Error("timeout");
        assert.equal(uid,"3");
        return {envelope:{from:[{address:"sender"}]},bodyStructure:{part:"1",type:"text/html"}};
      }
      async download(uid,part) {assert.equal(part,"1");return {content:[Buffer.from("notice")]};}
    }
    const {collectBounces} = load("src/server/bounce-sync.ts",{
      "server-only":{},imapflow:{ImapFlow},
      "../../lib/supabase/service":{createServiceClient:()=>({schema:()=>db})},
      "./naver-smtp":{officialMail:"sender",mailConfiguration:()=>"ready"},
      "./bounce-parser":{sender:"sender",noticePart:x=>x,parseBounce:()=>({})}
    });
    await collectBounces();
    assert.equal(state.last_uid,3);
    assert.equal(state.matched,1);
    assert.equal(state.result,"connection");
  } finally {
    if(env===undefined) delete process.env.NAVER_MAIL_PASSWORD;
    else process.env.NAVER_MAIL_PASSWORD=env;
  }
});
