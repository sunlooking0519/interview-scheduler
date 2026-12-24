import type { CardSlot, MailTemplate } from "../mail-template";
import Image from "next/image";

export function MailCard({ card }: { card?: string | null }) {
  if (!card) return null;
  return <Image src={"data:image/jpeg;base64," + card} alt="발신자 명함" unoptimized
    width={480} height={270} className="mt-4 h-auto w-full max-w-[480px]"/>;
}

export function CardPicker({ template, slot, change, disabled, label = "발송할 명함" }: {
  template: MailTemplate; slot: CardSlot; change: (slot: CardSlot) => void;
  disabled?: boolean; label?: string;
}) {
  if (!template.card && !template.card2) return null;
  return <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">{label}
    <select name="cardSlot" className="rounded-lg border border-slate-300 bg-white px-3 py-2"
      value={slot} disabled={disabled} onChange={e => change(e.target.value as CardSlot)}>
      {template.card && <option value="card">명함 1</option>}
      {template.card2 && <option value="card2">명함 2</option>}
    </select>
  </label>;
}
