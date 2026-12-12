import Link from "next/link";
import { requireSalesStaff } from "@/server/admin-auth";
import { officialMail, mailConfiguration } from "@/server/naver-smtp";
import { sendBatchItem } from "@/features/admin/components/proposal-send";
import Batch from "./batch";

export default async function Page() {
  const { supabase } = await requireSalesStaff();
  const { data, error } = await supabase.schema("scheduler").rpc("proposal_batch_options");
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-bold">제안서 일괄 발송</h1>
      <Link className="font-semibold text-indigo-700" href="/admin/proposals/history">발송 내역 →</Link>
    </div>
    {error || !data ? <p>수신자 정보를 불러오지 못했습니다. 새로고침해 주세요.</p>
      : mailConfiguration() !== "ready" ? <p>공식 메일 설정을 확인해 주세요.</p>
      : <Batch options={data} address={officialMail} sendAction={sendBatchItem} />}
  </div>;
}
