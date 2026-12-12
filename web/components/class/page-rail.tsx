"use client";

/** 페이지 썸네일 (펼쳤을 때만). 누르면 그 페이지로, 추가한 페이지는 옮기고 지울 수 있어요. */
import { useEffect, useMemo, useRef } from "react";
import type { Ink, LayoutItem } from "@/lib/class/api";
import { drawInk, pageSizes, visibleLayout, type PageSize } from "@/lib/class/ink";
import { baseInfo, paintBase, type Base } from "@/lib/class/pdf";
import { HandBox } from "@/components/v2/hand";

export function PageRail({
  base,
  layout,
  inks,
  current,
  marks,
  onGo,
  onMove,
  onRemove,
  onClose,
  readOnly,
}: {
  base: Base;
  layout: LayoutItem[];
  inks: Record<string, Ink | undefined>;
  current: string | null;
  marks: Record<string, string>;
  onGo: (key: string) => void;
  onMove: (key: string, dir: -1 | 1) => void;
  onRemove: (key: string) => void;
  onClose: () => void;
  readOnly?: boolean;
}) {
  const vis = useMemo(() => visibleLayout(layout), [layout]);
  const sizes = useMemo(() => pageSizes(vis, baseInfo(base)), [vis, base]);
  return (
    <aside aria-label="페이지" className="pointer-events-auto flex h-full w-[168px] flex-col border-l border-[#E2E2E2] bg-white">
      <div className="flex items-center justify-between px-3 py-2">
        <h2 className="m-0 text-[14px] font-bold">페이지 {vis.length}</h2>
        <button type="button" onClick={onClose} aria-label="페이지 목록 닫기" className="h-8 w-8 rounded-md hover:bg-[#F2F2F2]">
          ✕
        </button>
      </div>
      <ol className="m-0 flex-1 list-none overflow-y-auto px-3 pb-6">
        {vis.map((it, i) => (
          <li key={it.key} className="mb-3">
            <button
              type="button"
              onClick={() => onGo(it.key)}
              aria-current={current === it.key ? "page" : undefined}
              className={`relative block w-full rounded-md border-2 ${current === it.key ? "border-[#1F4FD1]" : "border-transparent"}`}
            >
              <Thumb base={base} item={it} size={sizes[i]} ink={inks[it.key]} />
              {marks[it.key] ? (
                <span className="absolute right-1 top-1 rounded bg-white/85" role="img" aria-label="미해결">
                  <HandBox state="attention" size={16} />
                </span>
              ) : null}
            </button>
            <div className="mt-1 flex items-center justify-between text-[12px] text-[#5C5C5C]">
              <span>
                {i + 1}
                {it.src === "blank" ? " · 빈 페이지" : it.src === "space" ? " · 풀이 공간" : ""}
              </span>
              {!readOnly ? (
                <span className="flex gap-[2px]">
                  <button type="button" aria-label={`${i + 1}페이지 위로`} disabled={i === 0} onClick={() => onMove(it.key, -1)} className="h-7 w-7 rounded-md bg-[#F2F2F2] disabled:opacity-30">
                    ↑
                  </button>
                  <button type="button" aria-label={`${i + 1}페이지 아래로`} disabled={i === vis.length - 1} onClick={() => onMove(it.key, 1)} className="h-7 w-7 rounded-md bg-[#F2F2F2] disabled:opacity-30">
                    ↓
                  </button>
                  {it.src !== "base" ? (
                    <button type="button" aria-label={`${i + 1}페이지 지우기`} onClick={() => onRemove(it.key)} className="h-7 w-7 rounded-md bg-[#F2F2F2]">
                      ✕
                    </button>
                  ) : null}
                </span>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}

/** 한 페이지 썸네일 (원본 + 필기). 학생 판서 모아보기 카드도 같이 써요. */
export function Thumb({ base, item, size, ink, width = 136 }: { base: Base; item: LayoutItem; size: PageSize; ink: Ink | undefined; width?: number }) {
  // 원본과 필기를 다른 캔버스에 그려요: 필기 한 획마다 PDF를 다시 그리지 않게 (페이지 목록을 열어 둔 채 필기해도 끊기지 않게).
  const bgRef = useRef<HTMLCanvasElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const k = width / size.w;
  useEffect(() => {
    const cancel = { cancelled: false };
    (async () => {
      const c = bgRef.current;
      if (!c) return;
      const s = k * Math.min(2, window.devicePixelRatio || 1);
      const off = document.createElement("canvas");
      off.width = Math.ceil(size.w * s);
      off.height = Math.ceil(size.h * s);
      const ctx = off.getContext("2d")!;
      ctx.setTransform(s, 0, 0, s, 0, 0);
      await paintBase(ctx, base, item, size, s, cancel);
      if (cancel.cancelled) return;
      c.width = off.width;
      c.height = off.height;
      c.getContext("2d")!.drawImage(off, 0, 0);
    })();
    return () => {
      cancel.cancelled = true;
    };
  }, [base, item, size, k]);
  useEffect(() => {
    const c = inkRef.current;
    if (!c) return;
    const t = setTimeout(() => {
      const s = k * Math.min(2, window.devicePixelRatio || 1);
      const w = Math.ceil(size.w * s), h = Math.ceil(size.h * s);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(s, 0, 0, s, 0, 0);
      drawInk(ctx, ink);
    }, 120);
    return () => clearTimeout(t);
  }, [ink, size, k]);
  return (
    <span className="relative block w-full bg-white shadow-sm" style={{ aspectRatio: `${size.w} / ${size.h}` }}>
      <canvas ref={bgRef} aria-hidden="true" className="absolute inset-0 block h-full w-full" />
      <canvas ref={inkRef} aria-hidden="true" className="absolute inset-0 block h-full w-full" />
    </span>
  );
}
