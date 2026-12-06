import "server-only";

import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { salesExportColumns, type SalesExportColumn } from "@/features/admin/sales-export";

const labels = new Map<string, SalesExportColumn>(salesExportColumns.map(([key, label]) => [label, key]));
const ids = ["__organization_id", "__owner_id", "__contact_ids", "__baseline"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateColumns = new Set<SalesExportColumn>(["visitDate", "updatedDate"]);
const contactColumns = new Set<SalesExportColumn>(["contactNames", "phone", "mobile", "email"]);
const proposal = new Map([["제출완료", "제출 완료"], ["기본제안서제출완료", "제출 완료"]]);
const allowed: Partial<Record<SalesExportColumn, Set<string>>> = {
  proposalStatus: new Set(["미제출", "제출 예정", "제출 완료"]),
  reaction: new Set(["관심 높음", "검토 중", "시기 대기", "보통", "예산 없음", "관심 없음", "응답 없음"]),
  contactMethod: new Set(["방문", "전화", "이메일", "지인 소개"]),
};

export type SalesImportRow = {
  row: number; organizationId: string; ownerId: string; contactIds: string[];
  columns: SalesExportColumn[]; baseline: Partial<Record<SalesExportColumn, string>>;
  values: Partial<Record<SalesExportColumn, string>>;
};

function valueOf(cell: ExcelJS.Cell, date: boolean): string {
  const value = cell.value;
  if (value === null || value === undefined) return "";
  if (Object.prototype.toString.call(value) === "[object Date]") return (value as Date).toISOString().slice(0, 10);
  if (typeof value === "string") return value.replace(/\r\n/g, "\n");
  if (typeof value === "number") return date ? "!invalid-date" : String(value);
  // Excel stores clickable email addresses as hyperlink objects. Only use the displayed text.
  const link = value as { text?: unknown; hyperlink?: unknown; formula?: unknown; sharedFormula?: unknown };
  if (typeof link.text === "string" && typeof link.hyperlink === "string"
    && link.formula === undefined && link.sharedFormula === undefined) return link.text.replace(/\r\n/g, "\n");
  throw new Error(`${cell.address} 셀에 수식 또는 지원하지 않는 값이 있습니다. 값으로 붙여넣어 주세요.`);
}

function normalized(column: SalesExportColumn, value: string): string {
  if (contactColumns.has(column)) return value;
  value = value.trim();
  if (column === "proposalStatus") return proposal.get(value.replace(/\s/g, "")) ?? value;
  return value;
}
function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
}

export async function parseSalesImport(buffer: Buffer): Promise<{ rows: SalesImportRow[]; digest: string; legacy: boolean }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet = workbook.getWorksheet("기관 목록") ?? workbook.getWorksheet("김경희");
  if (!sheet || sheet.rowCount > 2001) throw new Error("‘기관 목록’ 또는 ‘김경희’ 시트와 최대 2,000개 기관을 확인해 주세요.");
  const header = sheet.getRow(1);
  const count = header.cellCount;
  const columns: SalesExportColumn[] = [];
  let hiddenAt = 0;
  for (let index = 1; index <= count; index++) {
    const text = String(header.getCell(index).value ?? "");
    if (text === ids[0]) { hiddenAt = index; break; }
    const key = labels.get(text);
    if (!key || columns.includes(key)) throw new Error(`${index}열 제목을 확인해 주세요. 영업관리에서 내려받은 열 제목을 유지해야 합니다.`);
    columns.push(key);
  }
  const legacy = !hiddenAt;
  if (!columns.length || !legacy && ids.some((id, index) => String(header.getCell(hiddenAt + index).value ?? "") !== id))
    throw new Error("기관 식별값이 손상됐습니다. 사이트에서 새 엑셀을 내려받아 주세요.");
  const rows: SalesImportRow[] = [];
  const seen = new Set<string>();
  for (let number = 2; number <= sheet.rowCount; number++) {
    const row = sheet.getRow(number);
    if (!row.hasValues) continue;
    const organizationId = legacy ? "" : String(row.getCell(hiddenAt).value ?? "");
    const ownerId = legacy ? "" : String(row.getCell(hiddenAt + 1).value ?? "");
    if (!legacy && (!uuid.test(organizationId) || !uuid.test(ownerId) || seen.has(organizationId)))
      throw new Error(`${number}행의 기관 ID가 없거나 중복됩니다. 파일의 숨김 열을 확인해 주세요.`);
    if (!legacy) seen.add(organizationId);
    let contactIds: string[];
    let original: string[];
    try {
      contactIds = legacy ? [] : JSON.parse(String(row.getCell(hiddenAt + 2).value ?? ""));
      original = legacy ? columns.map(() => "") : JSON.parse(String(row.getCell(hiddenAt + 3).value ?? ""));
    } catch { throw new Error(`${number}행의 다운로드 기준값을 읽지 못했습니다.`); }
    if (!Array.isArray(contactIds) || contactIds.some((id) => !uuid.test(id))
      || !Array.isArray(original) || original.length !== columns.length || original.some((value) => typeof value !== "string"))
      throw new Error(`${number}행의 다운로드 기준값이 손상됐습니다.`);
    const baseline: SalesImportRow["baseline"] = {};
    const values: SalesImportRow["values"] = {};
    for (let index = 0; index < columns.length; index++) {
      const key = columns[index];
      baseline[key] = normalized(key, original[index]);
      values[key] = normalized(key, valueOf(row.getCell(index + 1), dateColumns.has(key)));
    }
    rows.push({ row: number, organizationId, ownerId, contactIds, columns, baseline, values });
  }
  if (!rows.length) throw new Error("업로드할 기관이 없습니다.");
  return { rows, digest: createHash("sha256").update(buffer).digest("hex"), legacy };
}

export type SalesImportChange = { field: SalesExportColumn; before: string; after: string };
export type SalesImportPlan = { row: number; organization: string; organizationId: string;
  changes: SalesImportChange[]; note: string; contacts: { id: string | null; changes: Record<string, string>; before: Record<string, string> }[];
  expectedUpdatedAt: string; expectedActivityAt: string | null;
};

export type CurrentSalesImportRow = {
  ownerId: string; name: string; updatedAt: string; activityAt: string | null;
  values: Partial<Record<SalesExportColumn, string>>;
  contacts: { id: string; name: string; phone: string; mobile: string; email: string }[];
};

export function matchLegacySalesImport(rows: SalesImportRow[], current: Map<string, CurrentSalesImportRow>, ownerId: string) {
  const names = new Map<string, string[]>();
  for (const [id, live] of current) {
    if (live.ownerId !== ownerId) continue;
    const name = live.name.trim().normalize("NFC");
    names.set(name, [...(names.get(name) ?? []), id]);
  }
  const issues: { row: number; message: string }[] = [];
  const seen = new Set<string>();
  const matched: SalesImportRow[] = [];
  for (const source of rows) {
    const name = (source.values.organization ?? "").trim().normalize("NFC");
    const matches = names.get(name) ?? [];
    if (matches.length !== 1 || seen.has(matches[0])) {
      issues.push({ row: source.row, message: matches.length === 0 ? `내 기관에서 ‘${name}’을 찾지 못했습니다.`
        : matches.length > 1 ? `‘${name}’ 기관이 여러 곳입니다. 새 엑셀로 다시 내려받아 주세요.`
          : `‘${name}’ 기관이 파일에 중복됐습니다.` });
      continue;
    }
    const id = matches[0];
    seen.add(id);
    const live = current.get(id)!;
    const columns = source.columns.filter((field) => field !== "updatedDate");
    matched.push({ ...source, organizationId: id, ownerId,
      contactIds: live.contacts.map((contact) => contact.id), columns,
      baseline: Object.fromEntries(columns.map((field) => [field, live.values[field] ?? ""])) });
  }
  return { matched, issues };
}

export function compareSalesImport(rows: SalesImportRow[], current: Map<string, CurrentSalesImportRow>, ownerId: string) {
  const plans: SalesImportPlan[] = [];
  const issues: { row: number; message: string }[] = [];
  let unchanged = 0;
  for (const source of rows) {
    const live = current.get(source.organizationId);
    if (!live || live.ownerId !== ownerId || source.ownerId !== ownerId) {
      issues.push({ row: source.row, message: "내 기관 목록에서 찾지 못했습니다." }); continue;
    }
    const changes: SalesImportChange[] = [];
    let note = "";
    let invalid = false;
    for (const field of source.columns) {
      if (contactColumns.has(field)) continue;
      const before = source.baseline[field] ?? "";
      const after = source.values[field] ?? "";
      const now = live.values[field] ?? "";
      if (!after || after === before || after === now) continue; // 빈 셀은 삭제 지시가 아닙니다.
      if (field === "notes" && before && after.startsWith(before) && now === after.slice(before.length).trim()) continue;
      if (after === "!invalid-date" || (dateColumns.has(field) && !validDay(after))) {
        issues.push({ row: source.row, message: `${field}: 날짜 형식을 확인해 주세요.` }); invalid = true; continue;
      }
      if (field === "category") {
        issues.push({ row: source.row, message: "기관 유형은 기관명에서 계산되는 값입니다. 기관명을 수정해 주세요." }); invalid = true; continue;
      }
      if (allowed[field] && !allowed[field].has(after)
        || field === "organization" && after.length > 200
        || field === "region" && after.length > 120) {
        issues.push({ row: source.row, message: `${field}: 선택 가능한 값과 길이를 확인해 주세요.` }); invalid = true; continue;
      }
      if (now !== before && now !== after) {
        issues.push({ row: source.row, message: `${field}: 다운로드 후 웹에서도 변경됐습니다.` }); invalid = true; continue;
      }
      if (field === "notes") {
        if (before && !after.startsWith(before)) {
          issues.push({ row: source.row, message: "기존 상담 내용을 수정했습니다. 기존 기록 수정은 웹 활동 타임라인에서 진행해 주세요." }); invalid = true; continue;
        }
        note = after.slice(before.length).trim();
        if (!note || note.length > 5000) { issues.push({ row: source.row, message: "추가한 상담 내용이 비었거나 너무 깁니다." }); invalid = true; }
      } else changes.push({ field, before, after });
    }
    const contactEdits: SalesImportPlan["contacts"] = [];
    if (source.columns.some((field) => contactColumns.has(field))) {
      if (source.contactIds.length !== live.contacts.length || source.contactIds.some((id, index) => live.contacts[index]?.id !== id)) {
        issues.push({ row: source.row, message: "담당자 구성이 변경됐습니다. 새 엑셀을 내려받아 주세요." }); invalid = true;
      } else {
        const fields = [["contactNames", "name"], ["phone", "phone"], ["mobile", "mobile"], ["email", "email"]] as const;
        const existingCount = source.contactIds.length;
        const names = source.columns.includes("contactNames") ? (source.values.contactNames ?? "").split("\n") : [];
        const requestedCount = source.columns.includes("contactNames") && (source.values.contactNames ?? "")
          ? Math.max(existingCount, names.length) : existingCount;
        if (requestedCount > existingCount && names.slice(existingCount).some((name) => !name.trim())) {
          issues.push({ row: source.row, message: "추가할 담당자의 이름을 각 줄에 입력해 주세요." }); invalid = true;
        }
        for (const [column, key] of fields) {
          if (!source.columns.includes(column)) continue;
          if (!(source.values[column] ?? "")) continue;
          const before = existingCount ? (source.baseline[column] ?? "").split("\n") : [];
          const after = (source.values[column] ?? "") ? (source.values[column] ?? "").split("\n") : [];
          if (before.length !== existingCount || after.length < existingCount || after.length > requestedCount) {
            if (source.values[column] !== source.baseline[column]) { issues.push({ row: source.row, message: "담당자 줄 순서가 달라졌습니다. 기존 줄을 유지해 주세요." }); invalid = true; }
            continue;
          }
          for (let index = 0; index < requestedCount; index++) {
            const value = (after[index] ?? "").trim();
            if (!value) continue;
            if (index >= existingCount) {
              let edit = contactEdits.find((item) => item.id === null && item.before.index === String(index));
              if (!edit) { edit = { id: null, changes: {}, before: { index: String(index) } }; contactEdits.push(edit); }
              edit.changes[key] = value;
              continue;
            }
            if (value === before[index].trim() || value === live.contacts[index][key]) continue;
            const currentValue = live.contacts[index][key];
            if (currentValue !== before[index].trim() && currentValue !== value) {
              issues.push({ row: source.row, message: `${column}: 다운로드 후 담당자 정보가 변경됐습니다.` }); invalid = true; continue;
            }
            if (key === "name" && value.length > 120 || value.length > 200 || key === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
              issues.push({ row: source.row, message: `${column}: 입력값을 확인해 주세요.` }); invalid = true; continue;
            }
            let edit = contactEdits.find((item) => item.id === source.contactIds[index]);
            if (!edit) { edit = { id: source.contactIds[index], changes: {}, before: {} }; contactEdits.push(edit); }
            edit.changes[key] = value;
            edit.before[key] = before[index].trim();
          }
        }
        for (const edit of contactEdits.filter((item) => item.id === null)) {
          if (!edit.changes.name || edit.changes.name.length > 120 || edit.changes.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(edit.changes.email)) {
            issues.push({ row: source.row, message: "새 담당자의 이름·이메일을 확인해 주세요." }); invalid = true;
          }
        }
      }
    }
    if (invalid) continue;
    if (changes.length || note || contactEdits.length) plans.push({ row: source.row, organization: live.name, organizationId: source.organizationId,
      changes, note, contacts: contactEdits, expectedUpdatedAt: live.updatedAt, expectedActivityAt: live.activityAt });
    else unchanged++;
  }
  return { plans, issues, unchanged };
}
