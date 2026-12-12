"use client";

import { FormEvent, useEffect, useState } from "react";
import { calendar, type CalItem, type StudentPick } from "@/lib/v2/api";
import { addDays, dayOfDate, weekdayName } from "@/lib/v2/format";
import { dayLabel, withOverlapCheck } from "@/components/v2/calendar/cal-utils";

export type CreateSeed = {
  date: string;
  start: string;
  end: string;
  studentId: number | null;
  mode?: "fixed" | "once" | "makeup";
  makeupFor?: string | null;
};

const MODES = [
  { key: "fixed", label: "고정 수업", hint: "매주 같은 요일·시간" },
  { key: "once", label: "변동 수업", hint: "이 날짜에 한 번" },
  { key: "makeup", label: "보강", hint: "취소된 수업을 메우는 수업" },
] as const;

export function LessonCreateDialog({
  seed,
  students,
  lockStudent,
  onClose,
  onCreated,
}: {
  seed: CreateSeed;
  students: StudentPick[];
  lockStudent: boolean;
  onClose: () => void;
  onCreated: (itemKey: string) => void;
}) {
  const [mode, setMode] = useState<"fixed" | "once" | "makeup">(seed.mode ?? "fixed");
  const [studentId, setStudentId] = useState<number | "">(seed.studentId ?? students[0]?.id ?? "");
  const [date, setDate] = useState(seed.date);
  const [start, setStart] = useState(seed.start);
  const [end, setEnd] = useState(seed.end);
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [until, setUntil] = useState("");
  const [eventType, setEventType] = useState<"extra" | "trial" | "other">("extra");
  const [makeupFor, setMakeupFor] = useState<string>(seed.makeupFor ?? "");
  const [cancelled, setCancelled] = useState<CalItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // 보강: cancelled lessons of this student in the last six weeks and the next two
  useEffect(() => {
    if (mode !== "makeup" || studentId === "") return;
    calendar
      .get(addDays(seed.date, -45), addDays(seed.date, 15), studentId)
      .then((d) => setCancelled(d.items.filter((i) => i.kind === "lesson" && i.status === "cancelled")))
      .catch(() => setCancelled([]));
  }, [mode, studentId, seed.date]);

  const wd = weekdayName(dayOfDate(date).wd);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (studentId === "") return;
    setBusy(true);
    setError("");
    try {
      const res = await withOverlapCheck((allow) =>
        calendar.create({
          student_id: studentId,
          mode,
          date,
          start_time: start,
          end_time: end,
          title: title.trim() || null,
          location: location.trim() || null,
          until: mode === "fixed" && until ? until : null,
          event_type: eventType,
          makeup_for: mode === "makeup" && makeupFor ? makeupFor : null,
          allow_overlap: allow,
        }),
      );
      if (res) onCreated(res.item_key);
    } catch (err) {
      setError(err instanceof Error ? err.message : "수업을 넣지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const field = "h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const seg = (on: boolean) => `flex min-h-[56px] flex-col items-start justify-center rounded-xl px-3 text-left ${on ? "border-2 border-black" : "border border-[#DADADA]"}`;

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 md:items-center md:p-4" onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        aria-labelledby="lc-title"
        className="flex max-h-[94vh] w-full min-w-0 max-w-[520px] flex-col gap-4 overflow-y-auto rounded-t-2xl bg-white p-5 md:rounded-2xl md:p-6"
      >
        <h2 id="lc-title" className="m-0 text-[21px] font-bold">
          수업 등록
        </h2>
        <div role="radiogroup" aria-label="수업 종류" className="grid grid-cols-3 gap-2">
          {MODES.map((m) => (
            <button key={m.key} type="button" role="radio" aria-checked={mode === m.key} onClick={() => setMode(m.key)} className={seg(mode === m.key)}>
              <span className="text-[15px] font-semibold">{m.label}</span>
              <span className="text-[12px] text-[#5C5C5C]">{m.hint}</span>
            </button>
          ))}
        </div>

        {lockStudent ? (
          <p className="m-0 text-[15px]">
            <span className="font-semibold">학생</span> {students.find((s) => s.id === studentId)?.name ?? ""}
          </p>
        ) : (
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">학생</span>
            <select className={field} value={studentId} onChange={(e) => setStudentId(e.target.value ? Number(e.target.value) : "")} required>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.grade})
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-2 sm:col-span-1">
            <span className="text-[14px] font-semibold">{mode === "fixed" ? "첫 수업 날짜" : "날짜"}</span>
            <input type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">시작</span>
            <input type="time" step={600} className={field} value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">끝</span>
            <input type="time" step={600} className={field} value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        {mode === "fixed" ? (
          <div className="flex flex-col gap-2">
            <p className="m-0 rounded-xl bg-[#F6F6F6] px-4 py-3 text-[15px]">
              매주 <b>{wd}요일 {start}–{end}</b>, {dayLabel(date)}부터 반복해요.
            </p>
            <label className="flex flex-col gap-2">
              <span className="text-[14px] font-semibold">
                끝나는 날 <span className="font-normal text-[#5C5C5C]">비우면 계속</span>
              </span>
              <input type="date" className={field} value={until} min={date} onChange={(e) => setUntil(e.target.value)} />
            </label>
          </div>
        ) : null}
        {mode === "once" ? (
          <div role="radiogroup" aria-label="변동 수업 종류" className="flex gap-2">
            {(
              [
                ["extra", "추가 수업"],
                ["trial", "체험"],
                ["other", "기타"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={eventType === k} onClick={() => setEventType(k)} className={`h-10 rounded-[10px] px-3 text-[14px] ${eventType === k ? "bg-black font-semibold text-white" : "border border-[#DADADA]"}`}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {mode === "makeup" ? (
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">어느 수업의 보강인가요</span>
            <select className={field} value={makeupFor} onChange={(e) => setMakeupFor(e.target.value)}>
              <option value="">연결하지 않음 (별도 보강)</option>
              {cancelled.map((c) => (
                <option key={c.key} value={c.key}>
                  {dayLabel(c.date)} {c.start}–{c.end} {c.memo ? `(${c.memo})` : "(취소)"}
                </option>
              ))}
              {makeupFor && !cancelled.some((c) => c.key === makeupFor) ? <option value={makeupFor}>고른 수업</option> : null}
            </select>
          </label>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">
              수업 이름 <span className="font-normal text-[#5C5C5C]">선택</span>
            </span>
            <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="수학Ⅰ 정규" />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">
              장소 <span className="font-normal text-[#5C5C5C]">선택</span>
            </span>
            <input className={field} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="온라인, 학생 집" />
          </label>
        </div>

        {error ? (
          <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
            {error}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="h-12 rounded-xl bg-[#F0F0F0] text-[15px] font-semibold">
            닫기
          </button>
          <button type="submit" disabled={busy || studentId === ""} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
            {busy ? "넣는 중" : mode === "fixed" ? "고정 수업 등록" : mode === "makeup" ? "보강 등록" : "수업 등록"}
          </button>
        </div>
      </form>
    </div>
  );
}
