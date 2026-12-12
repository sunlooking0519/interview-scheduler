"use client";

import { useActionState } from "react";

export function SmtpCheck({ check, initial }: { check: () => Promise<string>; initial: string }) {
  const [message, action, pending] = useActionState(check, initial);
  return <form action={action}>
    <p role="status" className="mb-3">{pending ? "네이버 로그인 확인 중…" : message}</p>
    <button disabled={pending} className="rounded-xl border border-slate-300 bg-white px-4 py-2 font-semibold disabled:opacity-50">
      SMTP 인증 검사
    </button>
    <p className="mt-2 text-xs">로그인만 확인하며 메일을 보내지 않습니다.</p>
  </form>;
}
