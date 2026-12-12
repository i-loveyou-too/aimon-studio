"use client";

import { useEffect, useState } from "react";

/**
 * One small message at the bottom of the screen, with an optional 되돌리기 button
 * (the Gmail pattern): changes happen right away and can be undone for a few seconds.
 * Call ``toast()`` from anywhere; ``<Toaster />`` lives in the teacher sidebar.
 */
type Toast = { id: number; text: string; tone: "ok" | "error"; action?: { label: string; run: () => void } };

let seq = 0;
const listeners = new Set<(t: Toast) => void>();

export function toast(text: string, opts: { tone?: "ok" | "error"; action?: { label: string; run: () => void } } = {}) {
  const t: Toast = { id: ++seq, text, tone: opts.tone ?? "ok", action: opts.action };
  listeners.forEach((l) => l(t));
}

export function Toaster() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    const on = (t: Toast) => {
      setList((l) => [...l.slice(-2), t]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== t.id)), t.action ? 7000 : 4000);
    };
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, []);
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4">
      {list.map((t) => (
        <div
          key={t.id}
          role={t.tone === "error" ? "alert" : "status"}
          className={`pointer-events-auto flex min-h-12 w-full max-w-[460px] items-center justify-between gap-3 rounded-xl px-4 py-2 text-[15px] shadow-[0_6px_24px_rgba(0,0,0,0.18)] ${t.tone === "error" ? "bg-[#7A1F0E] text-white" : "bg-[#1A1A1A] text-white"}`}
        >
          <span className="min-w-0">{t.text}</span>
          <span className="flex flex-none items-center gap-1">
            {t.action ? (
              <button
                type="button"
                onClick={() => {
                  t.action?.run();
                  setList((l) => l.filter((x) => x.id !== t.id));
                }}
                className="h-9 rounded-lg px-3 font-semibold text-[#FFE45C] hover:bg-white/10"
              >
                {t.action.label}
              </button>
            ) : null}
            <button type="button" aria-label="닫기" onClick={() => setList((l) => l.filter((x) => x.id !== t.id))} className="h-9 w-9 rounded-lg text-white/70 hover:bg-white/10">
              ×
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}
