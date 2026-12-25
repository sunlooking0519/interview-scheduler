import Link from "next/link";
import { requireAdmin } from "@/server/admin-auth";
import { FaxWork } from "./work";
import type { Destination } from "./start";

export default async function FaxPage() {
  const { supabase,user } = await requireAdmin();
  const db = supabase.schema("scheduler");
  async function destinations(kind: Destination["kind"]) {
    const rows: Destination[] = [];
    const size = 500;
    for (let start = 0; ; start += size) {
      const query = kind === "school"
        ? db.from("schools").select("id,name,province,district,level,contact_name,school_fax").not("school_fax","is",null).is("excluded_at",null)
        : db.from("sales_organizations").select("id,name,region,sales_fax").not("sales_fax","is",null);
      const { data, error } = await query.order("name").order("id").range(start,start+size-1);
      if (error || !data) return null;
      for (const row of data) {
        const fax = "school_fax" in row ? row.school_fax : row.sales_fax;
        if (!fax) continue;
        const area = "province" in row ? [row.province,row.district].filter(Boolean).join(" ") : row.region;
        rows.push({ kind, fax, contact:"province" in row ? row.contact_name?.trim().slice(0,60) : undefined, id:row.id, name:row.name, level: "province" in row ? row.level : null, area:area || "" });
      }
      if (data.length < size) return rows;
    }
  }
  const [files,schools,sales,pref] = await Promise.all([
    db.from("proposal_library").select("id,title").eq("enabled",true).order("created_at",{ascending:false}),
    destinations("school"), destinations("sales"),
    db.from("fax_drive_preferences").select("folder_id,folder_name,link_editable").eq("owner_id",user.id).maybeSingle(),
  ]);
  return <div className="w-full min-w-0 space-y-5 text-slate-900">
    <Link className="font-semibold text-indigo-700" href="/admin/proposals">← 제안서 보관함</Link>
    <h1 className="text-3xl font-bold">팩스 발송</h1>
    <p className="text-sm text-slate-600">제안서와 수신 기관을 선택한 뒤 팩스번호와 표지를 확인하세요. 최종 발송은 휴대폰 팩스 앱에서 진행합니다.</p>
    {files.error || !schools || !sales
      ? <p role="alert">목록을 불러오지 못했습니다. 새로고침해 주세요.</p>
      : <FaxWork owner={user.id} folder={pref.data ? {id:pref.data.folder_id,name:pref.data.folder_name,linkEditable:pref.data.link_editable} : null} files={files.data ?? []} destinations={[...schools,...sales]}/>}
  </div>;
}
