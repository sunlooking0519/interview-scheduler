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
