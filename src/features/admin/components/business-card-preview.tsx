"use client";

import Image from "next/image";
import { useId, useRef, useState } from "react";

export function BusinessCardPreview({ url, label, compact = false }: {
  url: string;
  label: string;
  compact?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [zoom, setZoom] = useState(false);

  return <>
    <button type="button" aria-label={`${label} 확대 보기`} aria-haspopup="dialog"
      className={`cursor-zoom-in rounded-lg hover:ring-2 hover:ring-inset hover:ring-indigo-400 ${compact ? "shrink-0" : "w-full"}`}
      onClick={() => dialog.current?.showModal()}>
      <Image src={url} alt={label} width={600} height={400} unoptimized
        className={compact ? "h-20 w-32 rounded-lg border border-slate-200 object-contain" : "max-h-52 w-full rounded-lg object-contain"} />
    </button>
    <dialog ref={dialog} aria-labelledby={title} onClose={() => setZoom(false)}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="fixed inset-0 m-auto w-[min(96vw,1100px)] max-w-none overflow-hidden rounded-2xl bg-white p-0 shadow-2xl backdrop:bg-slate-950/75">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <h2 id={title} className="mr-auto truncate font-bold">{label}</h2>
        <button type="button" className="shrink-0 rounded-lg bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-700"
          onClick={() => setZoom(!zoom)}>{zoom ? "화면 맞춤" : "2배 확대"}</button>
        <button type="button" className="shrink-0 rounded-lg bg-slate-900 px-4 py-2 text-sm text-white"
          onClick={() => dialog.current?.close()}>닫기</button>
      </div>
      <div key={String(zoom)} className="max-h-[calc(90dvh-4rem)] overflow-auto overscroll-contain">
        <Image src={url} alt={label} width={1200} height={800} unoptimized
          className={zoom ? "h-auto w-[200%] max-w-none" : "h-auto max-h-[calc(90dvh-4rem)] w-full object-contain"} />
      </div>
    </dialog>
  </>;
}
