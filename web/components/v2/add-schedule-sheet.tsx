"use client";

import { FormEvent, useState } from "react";
import { v2 } from "@/lib/v2/api";
import { dayOfDate, weekdayName } from "@/lib/v2/format";

const KINDS = [
  { value: "self", label: "자습" },
  { value: "academy", label: "학원" },
  { value: "school", label: "학교" },
  { value: "etc", label: "기타" },
];

export function AddScheduleSheet({
  studentId,
  date,
  onClose,
  onSaved,
}: {
  studentId: number;
  date: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { m, d, wd } = dayOfDate(date);
  const [kind, setKind] = useState("self");
  const [title, setTitle] = useState("");
  const [repeat, setRepeat] = useState(true);
  const [start, setStart] = useState("19:00");
  const [end, setEnd] = useState("22:00");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSaving(true);
    try {
      await v2.addSchedule(studentId, {
        kind,
        title: title.trim() || KINDS.find((k) => k.value === kind)!.label,
        // API weekday: 0 = Monday
        ...(repeat ? { weekday: (wd + 6) % 7 } : { date }),
        start_time: start,
        end_time: end,
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "저장하지 못했어요.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/40" onClick={onClose}>
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-[480px] flex-col gap-5 rounded-t-[20px] bg-white px-5 pb-[max(24px,env(safe-area-inset-bottom))] pt-6"
        aria-labelledby="add-schedule-title"
      >
        <h2 id="add-schedule-title" className="m-0 text-[19px] font-bold">
          일정 추가
        </h2>

        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 text-[15px] font-semibold">종류</legend>
          <div className="flex flex-wrap gap-2">
            {KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                aria-pressed={kind === k.value}
                onClick={() => setKind(k.value)}
                className={`h-10 rounded-full px-4 text-[15px] ${kind === k.value ? "bg-black font-semibold text-white" : "border border-[#D9D9D9]"}`}
              >
                {k.label}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">이름</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="독서실, 영어 학원"
            className="h-12 rounded-xl border border-[#D9D9D9] px-4 text-[16px] outline-none focus:border-black"
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">시작</span>
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="h-12 rounded-xl border border-[#D9D9D9] px-3 text-[16px]" />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">끝</span>
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="h-12 rounded-xl border border-[#D9D9D9] px-3 text-[16px]" />
          </label>
        </div>

        <label className="flex min-h-[44px] items-center gap-3 text-[15px]">
          <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} className="h-[18px] w-[18px] accent-black" />
          매주 {weekdayName(wd)}요일마다 반복 {repeat ? "" : `(이번엔 ${m}월 ${d}일만)`}
        </label>

        {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}

        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="h-[52px] rounded-[14px] bg-[#F0F0F0] text-[16px] font-semibold">
            닫기
          </button>
          <button type="submit" disabled={saving} className="h-[52px] rounded-[14px] bg-black text-[16px] font-semibold text-white disabled:opacity-60">
            {saving ? "저장하는 중" : "저장하기"}
          </button>
        </div>
      </form>
    </div>
  );
}
