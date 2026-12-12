"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/server/admin-auth";
import { createServiceClient } from "../../../../lib/supabase/service";

export async function setInstructorAccess(formData: FormData) {
  const { user: operator } = await requireAdmin();
  const id = String(formData.get("id") ?? "");
  const action = String(formData.get("action") ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || !["approve", "revoke", "leave", "resign", "restore"].includes(action)) redirect("/admin/members?result=invalid");
  let result = "error";
  try {
    const service = createServiceClient();
    const { data: { user }, error } = await service.auth.admin.getUserById(id);
    if (!error && user) {
      if (["admin", "super_admin"].includes(String(user.app_metadata.role ?? ""))) result = "protected";
      else if (action !== "approve") {
        const role = user.app_metadata.role;
        const allowed = role === "instructor" ? ["leave", "resign", "revoke"]
          : role === "on_leave" ? ["restore", "resign"]
          : role === "resigned" ? ["restore"] : [];
        if (!allowed.includes(action) || formData.get("expectedRole") !== role ||
            formData.get("confirmed") !== "yes") {
          result = "invalid";
        } else {
          const changedAt = new Date().toISOString();
          const nextRole = action === "leave" ? "on_leave" : action === "resign" ? "resigned"
            : action === "restore" ? "instructor" : "pending";
          const { error: updateError } = await service.auth.admin.updateUserById(id, {
            ...(action === "revoke" ? {} : { ban_duration: action === "restore" ? "none" : "876000h" }),
            app_metadata: {
              role: nextRole, status_changed_at: changedAt, status_changed_by: operator.id,
              ...(action === "resign" ? { resigned_at: changedAt, resigned_by: operator.id } : {}),
            },
          });
          if (!updateError) result = action === "restore" ? "restored" : action === "revoke" ? "revoked" : nextRole;
        }
      } else if (user.user_metadata.requested_role !== "instructor" ||
                 !["", "pending"].includes(String(user.app_metadata.role ?? ""))) result = "invalid";
      else {
        const candidateId = String(user.app_metadata.promotion_candidate_id ?? "");
        const { data: candidate, error: schemaError } = candidateId
          ? await service.schema("scheduler").from("interviews").select("id,name,email,hired_at").eq("id", candidateId).maybeSingle()
          : { data: null, error: null };
        if (!candidateId) result = "unlinked";
        else if (schemaError) result = "setup";
        else if ((!candidate?.hired_at || candidate.name.trim() !== String(user.user_metadata.full_name ?? "").trim() || (candidate.email && candidate.email.trim().toLowerCase() !== user.email?.toLowerCase()))) result = "unlinked";
        else {
          const { error: updateError } = await service.auth.admin.updateUserById(id, {
            ...(!user.email_confirmed_at ? { email_confirm: true } : {}),
            app_metadata: { role: "instructor", status_changed_at: new Date().toISOString(), status_changed_by: operator.id },
          });
          if (!updateError) result = "approved";
        }
      }
    }
  } catch { /* An unavailable Auth service is reported below. */ }
  if (["approved", "revoked", "on_leave", "resigned", "restored"].includes(result)) revalidatePath("/admin/members");
  redirect(`/admin/members?result=${result}`);
}
