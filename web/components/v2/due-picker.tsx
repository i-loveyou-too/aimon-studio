"use client";

import { addDays, dayOfDate, ymd } from "@/lib/v2/format";

/** "2026-11-27T22:00" (KST wall time, what <input type="datetime-local"> holds) <-> ISO. */
export const localToIso = (v: string) => (v ? `${v}:00+09:00` : "");
export const isoToLocal = (iso?: string | null) => (iso ? new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 16) : "");

/**
 * 마감 고르기: one tap for the usual choices (Todoist-style quick dates), the exact picker
 * right under it. Times default to 22:00, which is when students usually hand in.
 */
export function DuePicker({
  value,
  onChange,
  nextLessonIso,
  label = "마감",
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  nextLessonIso?: string | null;
  label?: string;
  id?: string;
}) {
  const today = ymd(new Date());
  const wd = dayOfDate(today).wd; // 0 = 일
  const toFri = (5 - wd + 7) % 7 || 7;
  const chips: { label: string; v: string }[] = [
    { label: "오늘 밤", v: `${today}T22:00` },
    { label: "내일", v: `${addDays(today, 1)}T22:00` },
    { label: "금요일", v: `${addDays(today, toFri)}T22:00` },
    { label: "일주일 뒤", v: `${addDays(today, 7)}T22:00` },
    ...(nextLessonIso ? [{ label: "다음 수업 전", v: isoToLocal(nextLessonIso) }] : []),
  ];
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[14px] font-semibold">
        {label}
      </label>
      <div className="flex flex-wrap gap-[6px]" role="group" aria-label={`${label} 빠르게 고르기`}>
        {chips.map((c) => (
          <button
            key={c.label}
            type="button"
            aria-pressed={value === c.v}
            onClick={() => onChange(c.v)}
            className={`h-9 rounded-full px-3 text-[13px] ${value === c.v ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white hover:border-[#9A9A9A]"}`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <input
        id={id}
        type="datetime-local"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black"
      />
    </div>
  );
}
