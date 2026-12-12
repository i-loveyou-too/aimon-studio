"use client";

import { useState } from "react";
import { dday as ddayApi, type Dday, type DdayMode, type ExamDate } from "@/lib/v2/api";
import { dayOfDate, weekdayName } from "@/lib/v2/format";
import { HandStar } from "@/components/v2/hand";

export const MODE_OPTIONS: { key: DdayMode; label: string }[] = [
  { key: "both", label: "둘 다" },
  { key: "naesin", label: "내신만" },
  { key: "suneung", label: "수능만" },
  { key: "hide", label: "숨기기" },
];

function dateLine(e: ExamDate): string {
  const a = dayOfDate(e.date);
  const thisYear = new Date().getFullYear();
  const y = Number(e.date.slice(0, 4));
  const start = `${y !== thisYear ? `${y}년 ` : ""}${a.m}월 ${a.d}일 ${weekdayName(a.wd)}요일`;
  if (!e.end_date) return start;
  const b = dayOfDate(e.end_date);
  return `${a.m}월 ${a.d}일–${b.m === a.m ? "" : `${b.m}월 `}${b.d}일`;
}

/** "D-12", "D-DAY", "2일째" */
function bigText(e: ExamDate): string {
  if (e.phase === "during") return e.days_total > 1 ? `${e.day_no}일째` : "D-DAY";
  return e.days_left === 0 ? "D-DAY" : `D-${e.days_left}`;
}

function Slot({ label, exam, star }: { label: string; exam: ExamDate | null; star: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-[6px] px-4 py-[14px]">
      <span className="flex items-center gap-1 text-[13px] font-semibold text-[#5C5C5C]">
        {label}
        {star && exam ? <HandStar size={16} rotate={-10} /> : null}
      </span>
      {exam ? (
        <>
          <span className="truncate text-[15px] font-semibold leading-[1.3]">{exam.title}</span>
          <span className={`text-[30px] font-bold leading-none tracking-[-0.04em] ${exam.phase === "during" ? "v2-hl self-start" : ""}`}>
            {bigText(exam)}
          </span>
          <span className="text-[13px] text-[#4A4A4A]">
            {exam.phase === "during" && exam.end_date ? `${dayOfDate(exam.end_date).m}월 ${dayOfDate(exam.end_date).d}일까지` : dateLine(exam)}
          </span>
        </>
      ) : (
        <span className="text-[14px] leading-[1.5] text-[#6E6E6E]">아직 시험일이 없어요. 림쌤이 넣으면 보여요.</span>
      )}
    </div>
  );
}

/** Student home D-DAY. The nearer of the two gets a star. */
export function DdayCard({ studentId, data, onChange }: { studentId: number; data: Dday; onChange: (d: Dday) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const mode = data.mode;
  if (mode === "hide" && !open) return null;

  const showN = mode === "both" || mode === "naesin";
  const showS = mode === "both" || mode === "suneung";
  const nearer =
    data.naesin && data.suneung ? (data.naesin.days_left <= data.suneung.days_left ? "naesin" : "suneung") : data.naesin ? "naesin" : "suneung";

  const pick = async (m: DdayMode) => {
    setBusy(true);
    try {
      onChange(await ddayApi.setMode(studentId, m));
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {mode !== "hide" ? (
        <div className="flex divide-x divide-[#E6E6E6] rounded-[14px] border border-[#E0E0E0]">
          {showN ? <Slot label="내신" exam={data.naesin} star={mode === "both" && nearer === "naesin"} /> : null}
          {showS ? <Slot label="수능" exam={data.suneung} star={mode === "both" && nearer === "suneung"} /> : null}
        </div>
      ) : null}
      <div className="flex justify-end">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="h-8 text-[13px] text-[#4A4A4A] underline underline-offset-4">
          {open ? "닫기" : "보기 설정"}
        </button>
      </div>
      {open ? <ModePicker mode={mode} busy={busy} onPick={pick} /> : null}
    </div>
  );
}

export function ModePicker({ mode, busy, onPick }: { mode: DdayMode; busy: boolean; onPick: (m: DdayMode) => void }) {
  return (
    <div role="radiogroup" aria-label="D-DAY 보기" className="grid grid-cols-4 gap-[6px]">
      {MODE_OPTIONS.map((o) => (
        <button
          key={o.key}
          type="button"
          role="radio"
          aria-checked={mode === o.key}
          disabled={busy}
          onClick={() => onPick(o.key)}
          className={`h-10 rounded-[10px] text-[14px] disabled:opacity-50 ${mode === o.key ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
