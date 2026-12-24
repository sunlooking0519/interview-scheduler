"use client";

import { MailCard } from "@/features/admin/components/mail-card";
import { useState } from "react";
import { cardLimit } from "@/features/admin/mail-template";

async function encodeCard(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error("10MB 이하의 JPG, PNG, WebP 이미지를 선택하세요.");
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("이미지를 처리할 수 없습니다.");
    const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.94, 0.85, 0.72, 0.55]) {
      const card = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (card && card.length <= cardLimit) return card;
    }
    throw new Error("이미지 크기를 줄여 다시 선택하세요.");
  } finally {
    image.close();
  }
}

export function CardInput({ slot, card, change, busy, setBusy }: {
  slot: "card" | "card2"; card?: string | null; change: (card: string | null) => void;
  busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const [error, setError] = useState("");
  return <fieldset className="space-y-2 rounded-xl bg-slate-50 p-3" disabled={busy}>
    <input type="hidden" name={slot} value={card ?? ""}/>
    <label className="block">명함 {slot === "card" ? 1 : 2} 이미지 (선택)
      <input type="file" accept="image/jpeg,image/png,image/webp" className="mt-2 block w-full font-normal"
        onChange={async event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          setBusy(true);
          setError("");
          try { change(await encodeCard(file)); }
          catch (e) { setError(e instanceof Error && e.name === "Error" ? e.message : "이미지를 읽지 못했습니다. 다른 파일을 선택하세요."); }
          finally { setBusy(false); }
        }}/>
    </label>
    <p className="font-normal text-slate-600">JPG, PNG, WebP · 최대 10MB · 발송 시 선택한 명함 한 장만 본문 하단에 표시됩니다.</p>
    {busy && <p role="status">이미지 처리 중…</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {card && <div className="max-w-48"><MailCard card={card}/></div>}
    {card && <button type="button" className="text-red-700 underline" onClick={() => { change(null); setError(""); }}>명함 삭제</button>}
  </fieldset>;
}
