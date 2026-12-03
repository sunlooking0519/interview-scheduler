import "server-only";

import { createHash } from "node:crypto";
import { schoolLevels } from "@/features/admin/school-filters";
import type { SchoolCheckRegion } from "@/features/admin/school-check-regions";
import { createServiceClient } from "../../lib/supabase/service";

type SourceRow = Record<string, unknown>;
type BasicSchool = { name: string; level: string; province: string; district: string; phone: string | null };
type DbSchool = BasicSchool & { id: string; education_office_code: string; school_code: string };
const basicFields = ["name", "level", "province", "district", "phone"] as const;
const validPhone = (value: string) => /^0\d{1,2}-\d{3,4}-\d{4}$/.test(value);

function differences(current: BasicSchool, official: BasicSchool) {
  return basicFields.flatMap(field => {
    const before = current[field];
    const after = official[field];
    const same = field === "phone" ? phoneFormat(before ?? "") === after : normalize(before ?? "") === normalize(after ?? "");
    return same ? [] : [{ field, before, after }];
  });
}
const field = (row: SourceRow, name: string) => String(row[name] ?? "").trim();
const normalize = (value: string) => value.normalize("NFC").replace(/\s+/g, "");
const phoneFormat = (value: string) => {
  const local = normalize(value).replace(/^\+?82-?/, "0").replace(/[()-]/g, "");
  return local.replace(/^(02|0\d{2})(\d{3,4})(\d{4})$/, "$1-$2-$3");
};
const identity = (level: string, name: string) => JSON.stringify([level, normalize(name)]);
const address = (value: string, district: string) => {
  const parts = value.trim().replace(/\s+/g, " ");
  const start = parts.indexOf(" " + district + " ");
  return start < 0 ? "" : normalize(parts.slice(start + district.length + 2).split("(")[0]);
};

export class SchoolCheckError extends Error {}

async function getJson(endpoint: string, values: Record<string, string>, provider: string, deadline?: AbortSignal) {
  try {
    const response = await fetch(endpoint + "?" + new URLSearchParams(values), {
      cache: "no-store",
      redirect: "error",
      signal: deadline ? AbortSignal.any([deadline, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error();
    return await response.json();
  } catch {
    throw new SchoolCheckError(provider + " 응답을 받지 못했습니다. 잠시 후 다시 확인해 주세요.");
  }
}

async function schoolInfo(region: SchoolCheckRegion, key: string) {
  return (await Promise.all(schoolLevels.map(async (level, index) => {
    const code = String(index + 2).padStart(2, "0");
    const data = await getJson("https://www.schoolinfo.go.kr/openApi.do", {
      apiKey: key, apiType: "0", sidoCode: region.code.slice(0, 2), sggCode: region.code, schulKndCode: code,
    }, "학교알리미") as { resultCode?: string; list?: SourceRow[] } | null;
    if (data?.resultCode !== "success" || !Array.isArray(data.list) || data.list.some(row =>
      !row || !field(row, "SCHUL_CODE") || !field(row, "SCHUL_NM") ||
      field(row, "SCHUL_KND_SC_CODE") !== code || !["N", "Y"].includes(field(row, "ABSCH_YN")) ||
      !["N", "Y"].includes(field(row, "CLOSE_YN"))
    )) throw new SchoolCheckError("학교알리미 " + level + " 응답을 확인할 수 없습니다. 인증키와 API 상태를 확인해 주세요.");
    return data.list.filter(row => field(row, "ABSCH_YN") === "N" && field(row, "CLOSE_YN") === "N").map(row => ({
      sourceId: field(row, "SCHUL_CODE"), detailId: field(row, "SHL_IDF_CD"), level,
      name: field(row, "SCHUL_NM"), phone: phoneFormat(field(row, "USER_TELNO")), address: field(row, "SCHUL_RDNMA"),
    }));
  }))).flat();
}

type NeisResponse = {
  RESULT?: { CODE?: string };
  schoolInfo?: [{ head?: [{ list_total_count?: number }, { RESULT?: { CODE?: string } }] }, { row?: SourceRow[] }];
};
async function neisSchools(region: SchoolCheckRegion, key: string): Promise<SourceRow[] | null> {
  const rows: SourceRow[] = [];
  let total: number | undefined;
  const seenPages = new Set<string>();
  for (let page = 1; page <= 20; page++) {
    const data = await getJson("https://open.neis.go.kr/hub/schoolInfo", {
      KEY: key, Type: "json", pIndex: String(page), pSize: "500", ATPT_OFCDC_SC_CODE: region.office,
    }, "나이스") as NeisResponse | null;
    const header = data?.schoolInfo?.[0]?.head;
    const count = header?.[0]?.list_total_count;
    const batch = data?.schoolInfo?.[1]?.row;
    if (data?.RESULT?.CODE === "INFO-100") throw new SchoolCheckError("나이스 API가 운영 서버에서 보낸 인증키를 거부했습니다. Vercel의 NEIS_API_KEY 값과 해당 환경변수로 재배포됐는지 확인해 주세요.");
    if (header?.[1]?.RESULT?.CODE !== "INFO-000" || typeof count !== "number" ||
      !Number.isSafeInteger(count) || !Array.isArray(batch) || !batch.length ||
      (total !== undefined && total !== count)) break;
    total = count;
    const signature = JSON.stringify(batch);
    if (seenPages.has(signature)) return null;
    seenPages.add(signature);
    rows.push(...batch);
    if (rows.length === total) {
      const unique = new Set(rows.map(row => JSON.stringify([field(row, "SD_SCHUL_CODE"), field(row, "SCHUL_KND_SC_NM")])));
      if (unique.size === rows.length && rows.every(row => field(row, "SD_SCHUL_CODE"))) return rows;
      break;
    }
    if (rows.length > total) break;
  }
  return null;
}

async function neisSchoolsByName(region: SchoolCheckRegion, key: string, official: Awaited<ReturnType<typeof schoolInfo>>) {
  const queries = [...new Map(official.map(school => [identity(school.level, school.name), school])).values()];
  const rows: SourceRow[] = [];
  const deadline = AbortSignal.timeout(30000);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, queries.length) }, async () => {
    while (next < queries.length && !deadline.aborted) {
      const school = queries[next++];
      const data = await getJson("https://open.neis.go.kr/hub/schoolInfo", {
        KEY: key, Type: "json", pIndex: "1", pSize: "100", ATPT_OFCDC_SC_CODE: region.office,
        SCHUL_NM: school.name, SCHUL_KND_SC_NM: school.level,
      }, "나이스", deadline) as NeisResponse | null;
      if (data?.RESULT?.CODE === "INFO-200") continue;
      if (data?.RESULT?.CODE === "INFO-100") throw new SchoolCheckError("나이스 API가 운영 서버에서 보낸 인증키를 거부했습니다. Vercel의 NEIS_API_KEY 값을 확인해 주세요.");
      const header = data?.schoolInfo?.[0]?.head;
      const batch = data?.schoolInfo?.[1]?.row;
      if (header?.[1]?.RESULT?.CODE !== "INFO-000" || !Array.isArray(batch) || header[0]?.list_total_count !== batch.length) {
        throw new SchoolCheckError("나이스 학교명 조회 결과가 불완전합니다. 잠시 후 다시 대조해 주세요.");
      }
      rows.push(...batch.filter(row => identity(field(row, "SCHUL_KND_SC_NM"), field(row, "SCHUL_NM")) === identity(school.level, school.name)));
    }
  }));
  if (deadline.aborted) throw new SchoolCheckError("나이스 학교명 조회 시간이 초과됐습니다. 잠시 후 다시 대조해 주세요.");
  return [...new Map(rows.map(row => [JSON.stringify(row), row])).values()];
}

async function existingSchools(db: ReturnType<typeof createServiceClient>) {
  const rows: DbSchool[] = [];
  let lastId: string | undefined;
  for (;;) {
    let query = db.schema("scheduler").from("schools")
      .select("id,education_office_code,school_code,name,level,province,district,phone").order("id").limit(500);
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) throw new SchoolCheckError("기존 학교 데이터를 불러오지 못했습니다.");
    if (!data?.length) return rows;
    rows.push(...data);
    lastId = data[data.length - 1].id;
  }
}

export async function checkSchoolDirectory(region: SchoolCheckRegion, db: ReturnType<typeof createServiceClient>) {
  const schoolInfoKey = process.env.SCHOOLINFO_API_KEY?.trim();
  const neisKey = process.env.NEIS_API_KEY?.trim();
  if (!schoolInfoKey || !neisKey) throw new SchoolCheckError("서버에 학교알리미와 나이스 API 인증키를 설정해 주세요.");
  const [official, bulkNeis, existing] = await Promise.all([schoolInfo(region, schoolInfoKey), neisSchools(region, neisKey), existingSchools(db)]);
  if (!official.length || new Set(official.map(row => row.sourceId)).size !== official.length) {
    throw new SchoolCheckError("학교알리미 목록이 비어 있거나 학교 식별자가 중복됩니다. 조회 범위와 원자료를 확인해 주세요.");
  }
  const neis = bulkNeis ?? await neisSchoolsByName(region, neisKey, official);

  const local = existing.filter(row => row.province === region.province && row.district === region.district);
  const officialNames = new Set(official.map(row => identity(row.level, row.name)));
  const officialCounts = new Map<string, number>();
  for (const row of official) {
    const name = identity(row.level, row.name);
    officialCounts.set(name, (officialCounts.get(name) ?? 0) + 1);
  }
  const candidates = [];
  const review = [];
  const replacements: { id: string; current: DbSchool; patch: Record<string, string | null> }[] = [];
  const confirmedIds = new Set<string>();
  let matched = 0;

  for (const school of official) {
    const nameKey = identity(school.level, school.name);
    const schoolAddress = address(school.address, region.district);
    const matches = neis.filter(row => field(row, "ATPT_OFCDC_SC_CODE") === region.office &&
      identity(field(row, "SCHUL_KND_SC_NM"), field(row, "SCHUL_NM")) === nameKey &&
      schoolAddress && address(field(row, "ORG_RDNMA"), region.district) === schoolAddress);
    const source = {
      name: school.name, level: school.level, address: school.address, phone: school.phone,
      sourceUrl: /^[a-f0-9-]{36}$/i.test(school.detailId)
        ? "https://www.schoolinfo.go.kr/ei/ss/Pneiss_b01_s0.do?SHL_IDF_CD=" + school.detailId
        : "https://www.schoolinfo.go.kr/index.jsp?GS_CD=" + encodeURIComponent(school.sourceId),
    };
    const proposed = { province: region.province, district: region.district, level: school.level, name: school.name, phone: school.phone };
    const sameName = local.filter(item => identity(item.level, item.name) === nameKey);
    const makeReview = (reason: string, currentRows: DbSchool[], officialCode?: string, allowReplacement = false) => {
      const current = currentRows.length === 1 ? currentRows[0] : undefined;
      const changes = current ? differences(current, proposed) : [];
      const patch = Object.fromEntries(changes.map(change => [change.field, change.after]));
      const canReplace = current && allowReplacement && changes.length > 0 &&
        !changes.some(change => change.field === "level" || (change.field === "phone" && !validPhone(school.phone)));
      const id = createHash("sha256").update(JSON.stringify([region.code, school.sourceId, currentRows, proposed])).digest("hex");
      if (canReplace) replacements.push({ id, current, patch });
      return { ...source, id, reason, changes, canReplace: Boolean(canReplace), officialCode,
        existingCodes: currentRows.map(item => item.education_office_code + " / " + item.school_code) };
    };
    if (officialCounts.get(nameKey) !== 1 || matches.length !== 1) {
      review.push(makeReview("학교명·학교급·도로명주소로 나이스 학교 한 곳을 확정할 수 없습니다.", sameName));
      continue;
    }
    const row = matches[0];
    const schoolCode = field(row, "SD_SCHUL_CODE");
    const currentRows = existing.filter(item => item.education_office_code === region.office && item.school_code === schoolCode);
    const duplicateName = sameName.some(item =>
      (item.education_office_code !== region.office || item.school_code !== schoolCode));
    if (duplicateName || currentRows.length > 1) {
      review.push(makeReview("등록된 학교명이 다른 코드와 겹치거나 같은 코드에 여러 학교급이 있습니다.",
        [...new Set([...currentRows, ...sameName])], schoolCode));
      continue;
    }
    const current = currentRows[0];
    if (current) {
      confirmedIds.add(current.id);
      const found = makeReview("같은 나이스 코드의 기존 정보와 공식 정보에 차이가 있습니다.", currentRows, schoolCode, true);
      if (found.changes.length) {
        review.push(found);
      } else matched++;
      continue;
    }
    const loaded = field(row, "LOAD_DTM");
    const date = loaded.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    const parsed = new Date(date + "T00:00:00Z");
    if (!/^\d{7}$/.test(schoolCode) || !validPhone(school.phone) ||
      !/^\d{8}$/.test(loaded) || Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(date)) {
      review.push(makeReview("학교코드, 대표전화 또는 자료 기준일 확인이 필요합니다.", [], schoolCode));
      continue;
    }
    const insert = {
      education_office_code: region.office, school_code: schoolCode, province: region.province,
      district: region.district, level: school.level, name: school.name, phone: school.phone, source_loaded_on: date,
    };
    const id = createHash("sha256").update(JSON.stringify([school.sourceId, source.address, insert])).digest("hex");
    candidates.push({ ...source, id, insert });
  }
  const unverified = local.filter(row => !confirmedIds.has(row.id) && !officialNames.has(identity(row.level, row.name)))
    .map(({ name, level }) => ({ name, level }));
  return { official: official.length, existing: local.length, matched, candidates, review, unverified, replacements };
}
