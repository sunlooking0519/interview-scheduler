import { requireAdmin } from "@/server/admin-auth";
import { checkSchoolDirectory, SchoolCheckError } from "@/server/school-check";
import { schoolCheckRegions } from "@/features/admin/school-check-regions";
import { createServiceClient } from "../../../../../lib/supabase/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const respond = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  await requireAdmin();
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return respond({ error: "잘못된 요청입니다." }, 403);

  let input;
  try {
    const raw = await request.text();
    if (raw.length > 32768) return respond({ error: "요청이 너무 큽니다." }, 413);
    input = JSON.parse(raw);
  } catch {
    return respond({ error: "요청을 읽을 수 없습니다." }, 400);
  }
  const region = schoolCheckRegions.find(item => item.code === input?.region);
  if (!region || !["preview", "apply", "replace"].includes(input?.mode)) return respond({ error: "비교할 지역을 선택해 주세요." }, 400);
  const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  const ids: unknown = input.ids;
  if (input.mode === "apply" && (!Array.isArray(ids) || !ids.length || ids.length > 400 ||
    ids.some(id => !validId(id)))) {
    return respond({ error: "등록할 학교를 선택해 주세요." }, 400);
  }
  if (input.mode === "replace" && !validId(input.id)) return respond({ error: "교체할 학교 정보를 선택해 주세요." }, 400);
  try {
    const db = createServiceClient();
    const { candidates, replacements, ...summary } = await checkSchoolDirectory(region, db);
    if (input.mode === "preview") {
      return respond({ ...summary, checkedAt: new Date().toISOString(),
        candidates: candidates.map(({ id, level, name, address, phone, sourceUrl }) => ({ id, level, name, address, phone, sourceUrl })) });
    }
    if (input.mode === "replace") {
      const replacement = replacements.find(row => row.id === input.id);
      const stale = () => respond({ error: "확인 이후 학교 정보가 변경됐습니다. 공식 목록을 다시 대조해 주세요." }, 409);
      if (!replacement) return stale();
      const { current, patch } = replacement;
      let update = db.schema("scheduler").from("schools")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", current.id).eq("education_office_code", current.education_office_code)
        .eq("school_code", current.school_code).eq("level", current.level)
        .eq("province", current.province).eq("district", current.district).eq("name", current.name);
      update = current.phone === null ? update.is("phone", null) : update.eq("phone", current.phone);
      const { data, error } = await update.select("id");
      if (error) return respond({ error: "학교 정보를 교체하지 못했습니다." }, 503);
      if (data?.length !== 1) return stale();
      return respond({ replaced: true, existing: summary.existing + Number(current.province !== region.province || current.district !== region.district) });
    }
    const selected = new Set(ids as string[]);
    const rows = candidates.filter(row => selected.has(row.id)).map(row => row.insert);
    if (rows.length !== selected.size) return respond({ error: "목록이 변경됐거나 다른 관리자가 이미 등록했습니다. 다시 확인해 주세요." }, 409);
    const { data, error } = await db.schema("scheduler").from("schools")
      .upsert(rows, { onConflict: "education_office_code,school_code,level", ignoreDuplicates: true }).select("id");
    if (error) return respond({ error: "신규 학교를 저장하지 못했습니다." }, 503);
    return respond({ added: data?.length ?? 0, skipped: rows.length - (data?.length ?? 0) });
  } catch (error) {
    return respond({ error: error instanceof SchoolCheckError ? error.message : "학교 목록을 확인하지 못했습니다." }, 503);
  }
}
