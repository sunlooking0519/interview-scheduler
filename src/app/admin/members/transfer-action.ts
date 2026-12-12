"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/server/admin-auth";

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export async function transferSchools(form: FormData) {
  return transfer(form, "school");
}

export async function transferSales(form: FormData) {
  return transfer(form, "sales");
}

async function transfer(form: FormData, kind: "school" | "sales") {
  const { supabase } = await requireAdmin();
  const from = String(form.get("from") ?? "");
  const to = String(form.get("to") ?? "");
  const ids = form.getAll(kind).map(String);
  const reason = String(form.get("reason") ?? "").trim();
  const memo = String(form.get("memo") ?? "").trim();
  if (form.get("confirm") !== "yes" || from === to || !ids.length || ids.length > 5000 ||
      new Set(ids).size !== ids.length || ![from, to, ...ids].every(id => uuid.test(id)) ||
      !reason || reason.length > 100 || memo.length > 2000) {
    redirect("/admin/members?result=invalid");
  }

  const db = supabase.schema("scheduler");
  const params = { p_from: from, p_to: to, p_reason: reason, p_memo: memo || null };
  const { data, error } = kind === "sales"
    ? await db.rpc("transfer_sales_organizations", { ...params, p_organization_ids: ids })
    : await db.rpc("transfer_schools", { ...params, p_school_ids: ids });
  if (error || !data) redirect("/admin/members?result=transferError");
  revalidatePath("/admin/members");
  revalidatePath(kind === "sales" ? "/admin/sales" : "/admin/schools", "layout");
  redirect("/admin/members/transfers?id=" + data);
}

type Profile = {
  id: string; name: string; address: string | null; region: string | null;
  stage: string; status: string; action: string | null; due: string | null;
};
export type SalesConflict = { source: Profile; target: Profile; version: string };

export async function previewSales(from: string, to: string, ids: string[]): Promise<SalesConflict[] | null> {
  const { supabase } = await requireAdmin();
  if (!Array.isArray(ids) || !ids.length || ids.length > 5000 || from === to ||
      ![from, to, ...ids].every(id => typeof id === "string" && uuid.test(id))) return null;
  const { data, error } = await supabase.schema("scheduler").rpc("preview_sales_conflicts", {
    p_from: from, p_to: to, p_ids: ids,
  });
  return error || !Array.isArray(data) ? null : data;
}

export async function mergeSales(form: FormData) {
  const { supabase } = await requireAdmin();
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const [from, to, source, target] = ["from", "to", "source", "target"].map(value);
  const version = value("version");
  const reason = value("reason");
  const memo = value("memo");
  if (![from, to, source, target].every(id => uuid.test(id)) || from === to || source === target ||
      !/^[a-f0-9]{32}$/.test(version) || value("confirmMerge") !== "yes" ||
      ![value("status"), value("schedule")].every(choice => ["source", "target"].includes(choice)) ||
      !reason || reason.length > 100 || memo.length > 2000) redirect("/admin/members?result=invalid");
  const { data, error } = await supabase.schema("scheduler").rpc("merge_sales_pair", {
    p_from: from, p_to: to, p_source: source, p_target: target, p_version: version,
    p_status: value("status"), p_schedule: value("schedule"), p_reason: reason, p_memo: memo || null,
  });
  if (error || !data) redirect("/admin/members?result=transferError");
  revalidatePath("/admin/members");
  revalidatePath("/admin/sales", "layout");
  redirect("/admin/members/transfers?id=" + data);
}
