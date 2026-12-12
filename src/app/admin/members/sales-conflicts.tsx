"use client";

import { useFormStatus } from "react-dom";
import { mergeSales, type SalesConflict } from "./transfer-action";

const labels: Record<string, string> = {
  lead: "신규", contacted: "접촉", meeting: "상담", proposal: "제안", won: "성사", lost: "종료",
  pending: "대기", waiting_reply: "회신 대기", responded: "응답", paused: "보류", done: "완료",
};

function MergeButton() {
  const { pending } = useFormStatus();
  return <button disabled={pending} className="rounded-lg bg-rose-700 px-3 py-2 text-white">
    {pending ? "병합 중…" : "이 두 기관만 병합"}
  </button>;
}

export function SalesConflicts({ pairs, from, to, reason, memo, exclude, back }: {
  pairs: SalesConflict[]; from: string; to: string; reason: string; memo: string;
  exclude: () => void; back: () => void;
}) {
  return <div className="mt-4 space-y-3">
    <p className="font-bold text-amber-900">동명 기관 {pairs.length}곳 · 이관 보류</p>
    <p>같은 기관인지 확인하세요. 병합은 한 쌍씩 처리하며 나머지는 이관되지 않습니다. 다른 기관이면 선택에서 제외하거나 이름을 구분한 뒤 다시 시도하세요.</p>
    <div className="flex gap-3 font-semibold text-indigo-700">
      <button type="button" onClick={exclude}>동명 기관 모두 제외</button>
      <button type="button" onClick={back}>선택 수정</button>
    </div>
    {pairs.map(({ source, target, version }) => <details key={source.id} className="rounded-xl border p-3">
      <summary className="cursor-pointer font-bold">{source.name} · 비교 및 병합</summary>
      <form action={mergeSales} className="mt-3 space-y-3">
        {Object.entries({ from, to, source: source.id, target: target.id, version, reason, memo }).map(([name, value]) =>
          <input type="hidden" key={name} name={name} value={value} />)}
        {([source, target]).map((row, index) => <section key={row.id} className="rounded-lg bg-slate-50 p-3">
          <a className="font-semibold text-indigo-800 underline" href={"/admin/sales/" + row.id} target="_blank" rel="noopener noreferrer">
            {index ? "인수자" : "인계자"} · {row.name} ↗
          </a>
          <p>{row.address || row.region || "주소 미등록"}</p>
          <p>{labels[row.stage] ?? row.stage} · {labels[row.status] ?? row.status}</p>
          <p>{row.action || "후속 업무 미등록"} · {row.due ? new Date(row.due).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "일정 없음"}</p>
        </section>)}
        {["status","schedule"].map(name => <label className="block" key={name}>
          {name === "status" ? "유지할 영업 단계·후속 상태" : "유지할 후속 업무·연락 일정"}
          <select required defaultValue="" name={name} className="mt-1 block w-full rounded border p-2">
            <option value="">선택하세요</option><option value="source">인계자 기록</option><option value="target">인수자 기록</option>
          </select>
        </label>)}
        <p>인수자 기관에 양쪽 명함·연락처·활동·미팅·제안서를 모읍니다. 인계자 기관은 별도 목록에서 삭제되며 화면에서 되돌릴 수 없습니다.</p>
        <label className="block"><input type="checkbox" name="confirmMerge" value="yes" required /> 같은 기관임을 확인하고 병합합니다.</label>
        <MergeButton />
      </form>
    </details>)}
  </div>;
}
