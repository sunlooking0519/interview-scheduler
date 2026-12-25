"use server";

import { requireAdmin } from "@/server/admin-auth";
import type { Destination } from "./start";
import type { Job } from "../../sales/fax/fax";

export async function prepareSchool(row:Destination,ids:string[],recipient:string,cover:boolean):Promise<Job|null> {
  const {supabase}=await requireAdmin();
  const db=supabase.schema("scheduler");
  const {data:id,error}=await db.rpc("prepare_fax",{
    p_kind:row.kind,p_org:row.id,p_number:row.fax,p_files:ids,p_recipient:recipient.trim(),p_cover:cover
  });
  if(error || !id) return null;
  const {data}=await db.rpc("fax_workspace",{p_kind:row.kind,p_org:row.id,p_job:id});
  if(!data?.job || data.job.organization!==row.name || data.job.number!==row.fax) return null;
  return data.job;
}
