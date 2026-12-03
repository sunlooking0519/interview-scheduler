"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import Image from "next/image";

type View = { scale: number; x: number; y: number };
const INITIAL_VIEW: View = { scale: 1, x: 0, y: 0 };

export function ResumeImagePreview({ src, name }: { src: string; name: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const imageSize = useRef({ width: 0, height: 0 });
  const drag = useRef<{ pointerX: number; pointerY: number; x: number; y: number } | null>(null);
  const [view, setView] = useState<View>(INITIAL_VIEW);

  function limitPan(scale: number, x: number, y: number): View {
    const frame = viewport.current;
    const image = imageSize.current;
    if (!frame || !image.width || !image.height || scale <= 1) return INITIAL_VIEW;
    const fit = Math.min((frame.clientWidth - 16) / image.width, (frame.clientHeight - 16) / image.height);
    const maxX = Math.max(0, (image.width * fit * scale - frame.clientWidth) / 2);
    const maxY = Math.max(0, (image.height * fit * scale - frame.clientHeight) / 2);
    return { scale, x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) };
  }

  useEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    const zoomWithWheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = frame.getBoundingClientRect();
      const pointerX = event.clientX - bounds.left - bounds.width / 2;
      const pointerY = event.clientY - bounds.top - bounds.height / 2;
      setView((current) => {
        const scale = Math.max(1, Math.min(5, current.scale * Math.exp(-event.deltaY * 0.0015)));
        if (scale === 1) return INITIAL_VIEW;
        const ratio = scale / current.scale;
        return limitPan(scale, pointerX - (pointerX - current.x) * ratio, pointerY - (pointerY - current.y) * ratio);
      });
    };
    frame.addEventListener("wheel", zoomWithWheel, { passive: false });
    return () => frame.removeEventListener("wheel", zoomWithWheel);
  }, []);

  function zoom(factor: number) {
    setView((current) => limitPan(Math.max(1, Math.min(5, current.scale * factor)), current.x, current.y));
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (view.scale <= 1) return;
    drag.current = { pointerX: event.clientX, pointerY: event.clientY, x: view.x, y: view.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const { pointerX, pointerY, x, y } = drag.current;
    setView((current) => limitPan(current.scale, x + event.clientX - pointerX, y + event.clientY - pointerY));
  }

  return <div className="bg-slate-50">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2 text-xs text-slate-600">
      <span>마우스 휠로 확대·축소 · 확대 후 드래그로 이동</span>
      <div className="flex items-center gap-2" role="group" aria-label="이미지 배율 조절">
        <button type="button" onClick={() => zoom(0.8)} disabled={view.scale <= 1} aria-label="축소" className="min-h-10 min-w-10 rounded-lg border border-slate-300 bg-white text-lg disabled:opacity-40">−</button>
        <span className="min-w-11 text-center font-semibold">{Math.round(view.scale * 100)}%</span>
        <button type="button" onClick={() => zoom(1.25)} disabled={view.scale >= 5} aria-label="확대" className="min-h-10 min-w-10 rounded-lg border border-slate-300 bg-white text-lg disabled:opacity-40">+</button>
        <button type="button" onClick={() => setView(INITIAL_VIEW)} disabled={view.scale === 1} className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 font-semibold disabled:opacity-40">원래 크기</button>
      </div>
    </div>
    <div ref={viewport} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} className={`relative h-[min(65dvh,700px)] w-full overflow-hidden touch-none ${view.scale > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}>
      <Image src={src} alt={`${name} 이력서`} fill unoptimized sizes="(max-width: 900px) 94vw, 900px" draggable={false} onLoad={(event) => { imageSize.current = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }; }} className="pointer-events-none select-none object-contain p-2" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} />
    </div>
  </div>;
}
