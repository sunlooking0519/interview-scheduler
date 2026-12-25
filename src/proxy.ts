import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAdmin, isInterviewStaff, isSalesStaff } from "../lib/supabase/admin-role";

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const isLoginPage = ["/admin/login", "/admin/signup"].includes(request.nextUrl.pathname);
  const adminOnly = request.nextUrl.pathname.startsWith("/admin/members");
  const salesOnly = request.nextUrl.pathname.startsWith("/admin/sales") ||
    request.nextUrl.pathname === "/admin/google/drive" ||
    (request.nextUrl.pathname === "/admin/google/callback" && request.nextUrl.searchParams?.get("state")?.startsWith("fax-"));

  function loginRedirect() {
    const target = request.nextUrl.clone();
    target.pathname = "/admin/login";
    target.search = "";
    const job = request.nextUrl.searchParams?.get("job");
    if (request.nextUrl.pathname === "/admin/sales/fax" && job && /^[a-f0-9-]{36}$/.test(job))
      target.searchParams.set("faxJob", job);
    const redirect = NextResponse.redirect(target);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  }

  if (!url || !key) return isLoginPage ? response : loginRedirect();

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  try {
    const { data: { user }, error } = await supabase.auth.getUser();
    if (!isLoginPage && (error || !user || (adminOnly ? !isAdmin(user) : salesOnly ? !isSalesStaff(user) : !isInterviewStaff(user)))) return loginRedirect();
  } catch {
    if (!isLoginPage) return loginRedirect();
  }
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = { matcher: ["/admin/:path*"] };
