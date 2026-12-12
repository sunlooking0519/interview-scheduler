"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createClient } from "../../../../lib/supabase/client";

export function ApprovalBadge({ initial }: { initial: number | null }) {
  const [count, setCount] = useState(initial);
  useEffect(() => {
    const db = createClient().schema("scheduler");
    let active = true;
    let busy = false;
    async function refresh() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const { data, error } = await db.rpc("pending_proposal_count");
        if (active && !error && typeof data === "number") setCount(data);
      } finally {
        busy = false;
      }
    }
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  if (!count) return null;
  return <Link href="/admin/proposals/recipients" prefetch={false}
    aria-label={`수신 이메일 승인 대기 ${count}건`} title={`승인 대기 ${count}건 보기`}
    className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-bold text-white hover:bg-red-700">
    {count}
  </Link>;
}
