"use client";

import { ApprovalBadge } from "./approval-badge";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAdmin } from "@/app/admin/actions";

export function AdminNavigation({ role, badgeKey, pending = null }: { role: string; badgeKey?: string; pending?: number | null }) {
  const pathname = usePathname();
  if (pathname === "/admin/login" || pathname === "/admin/signup") return null;
  const links = [
    { href: "/admin", text: "면접 관리", active: pathname === "/admin" },
    ...(["admin", "super_admin", "instructor"].includes(role) ? [
      { href: "/admin/sales", text: "영업 관리", active: pathname === "/admin/sales" || (pathname.startsWith("/admin/sales/") && !pathname.startsWith("/admin/sales/cards")) },
      { href: "/admin/sales/cards", text: "명함 관리", active: pathname.startsWith("/admin/sales/cards") },
      { href: "/admin/schools", text: "학교 관리", active: pathname.startsWith("/admin/schools") },
    ] : []),
    ...(["admin", "super_admin"].includes(role) ? [
      { href: "/admin/proposals", text: "제안서 관리", active: pathname.startsWith("/admin/proposals") },
      { href: "/admin/members", text: "강사 관리", active: pathname.startsWith("/admin/members") },
    ] : []),
  ];
  return <nav aria-label="관리자 메뉴" className="mb-6 flex flex-wrap items-center gap-2">{links.map((link) => <span key={link.href} className="inline-flex items-center gap-1">
    <Link href={link.href} aria-current={link.active ? "page" : undefined} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold aria-[current=page]:border-indigo-500 aria-[current=page]:text-indigo-700">{link.text}</Link>
    {link.href === "/admin/proposals" && <ApprovalBadge key={badgeKey} initial={pending} />}
  </span>)}<form action={logoutAdmin} className="ml-auto"><button type="submit" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">로그아웃</button></form></nav>;
}
