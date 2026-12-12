import { Header } from "@/components/layout/header";
import { AdminNavigation } from "@/features/admin/components/admin-navigation";
import { getAdminSession } from "@/server/admin-auth";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  let role = "";
  let pending: number | null = null;
  try {
    const { user, supabase } = await getAdminSession();
    role = String(user?.app_metadata.role ?? "");
    if (role === "admin" || role === "super_admin") {
      const { data } = await supabase.schema("scheduler").rpc("pending_proposal_count");
      if (typeof data === "number") pending = data;
    }
  } catch { /* Login and signup also render inside this layout. */ }
  return <><Header /><main className="mx-auto w-full max-w-[1680px] min-w-0 px-4 py-6 sm:px-6 lg:px-8 md:py-12"><AdminNavigation role={role} pending={pending} badgeKey={crypto.randomUUID()} />{children}</main></>;
}
