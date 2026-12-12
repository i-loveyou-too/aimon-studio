"use client";

import { MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calendar, type CalItem, type StudentPick } from "@/lib/v2/api";
import { addDays, dayOfDate, weekdayName, ymd } from "@/lib/v2/format";
import { LessonCreateDialog, type CreateSeed } from "@/components/v2/calendar/lesson-create-dialog";
import { LessonPanel, type PanelStart } from "@/components/v2/calendar/lesson-panel";
import { View, lanes, live, rangeOf, shift, tint, title, toHm, toMin } from "@/components/v2/calendar/cal-utils";
import { PEN_GREEN as PEN_OK, PEN_RED as PEN } from "@/components/v2/hand";

const HOUR_PX = 56;
const VIEWS: { key: View; label: string }[] = [
  { key: "month", label: "월" },
  { key: "week", label: "주" },
  { key: "day", label: "일" },
];

/**
 * The lesson calendar. Without ``studentId`` it is the teacher's whole calendar with a student
 * filter; with it, the calendar inside one student's screen. Empty space creates a lesson; a
 * lesson opens the side panel (리포트, 숙제·PDF, 일정 변경·취소, 보강).
 */
export function LessonCalendar({
  studentId = null,
  students,
  initialView = "week",
  onChanged,
}: {
  studentId?: number | null;
  students: StudentPick[];
  initialView?: View;
  onChanged?: () => void;
}) {
  const today = ymd(new Date());
  // Phones start on the day view; it is only rendered after sign-in, so there is no server render to match.
  const [view, setView] = useState<View>(() => (typeof window !== "undefined" && window.innerWidth < 768 ? "day" : initialView));
  const [anchor, setAnchor] = useState(today);
  const [filter, setFilter] = useState<number | null>(null);
  const [items, setItems] = useState<CalItem[] | null>(null);
  const [error, setError] = useState("");
  const [showDue, setShowDue] = useState(true);
  const [seed, setSeed] = useState<CreateSeed | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [panelStart, setPanelStart] = useState<PanelStart | null>(null);
  const loadGeneration = useRef(0);

  const who = studentId ?? filter;
  const [start, end] = rangeOf(view, anchor);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    try {
      const data = await calendar.get(start, end, who);
      if (generation !== loadGeneration.current) return;
      setItems(data.items);
      setError("");
    } catch (e) {
      if (generation !== loadGeneration.current) return;
      setError(e instanceof Error ? e.message : "캘린더를 불러오지 못했어요.");
    }
  }, [start, end, who]);

  useEffect(() => {
    load();
  }, [load]);

  const refresh = (nextKey?: string | null) => {
    if (nextKey !== undefined) setOpenKey(nextKey);
    load();
    onChanged?.();
  };

  const shown = useMemo(() => (items ?? []).filter((i) => showDue || i.kind === "lesson"), [items, showDue]);
  const byDay = useMemo(() => {
    const m: Record<string, CalItem[]> = {};
    shown.forEach((i) => (m[i.date] ||= []).push(i));
    return m;
  }, [shown]);
  const open = (items ?? []).find((i) => i.key === openKey) ?? null;

  const days = useMemo(() => {
    const out: string[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
  }, [start, end]);

  const counts = useMemo(() => {
    const ls = (items ?? []).filter(live);
    return {
      lessons: ls.length,
      noReport: ls.filter((i) => i.date <= today && i.report !== "published").length,
      dues: (items ?? []).filter((i) => i.kind === "due").length,
      clashes: ls.filter((i) => i.conflict).length,
    };
  }, [items, today]);

  const create = (date: string, startHm?: string) => {
    const s = startHm ?? "18:00";
    setSeed({ date, start: s, end: toHm(Math.min(toMin(s) + 120, 23 * 60 + 30)), studentId: who });
  };

  const navBtn = "flex h-10 w-10 items-center justify-center rounded-full text-[20px] text-black hover:bg-[#F3F1EA]";

  return (
    <section aria-label="수업 캘린더" className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="flex items-center gap-1">
          <h2 className="m-0 mr-2 text-[24px] font-bold tracking-[-0.03em]" aria-live="polite">
            {title(view, anchor)}
          </h2>
          <button type="button" aria-label="이전" onClick={() => setAnchor(shift(view, anchor, -1))} className={navBtn}>
            ‹
          </button>
          <button type="button" aria-label="다음" onClick={() => setAnchor(shift(view, anchor, 1))} className={navBtn}>
            ›
          </button>
          {today < start || today > end ? (
            <button type="button" onClick={() => setAnchor(today)} className="ml-1 h-10 px-2 text-[14px] underline underline-offset-4">
              오늘로
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {studentId === null ? (
            <select
              aria-label="학생 필터"
              value={filter ?? ""}
              onChange={(e) => setFilter(e.target.value ? Number(e.target.value) : null)}
              className="h-10 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[14px]"
            >
              <option value="">모든 학생</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : null}
          <div role="group" aria-label="보기" className="flex">
            {VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                aria-pressed={view === v.key}
                onClick={() => setView(v.key)}
                className={`h-10 px-3 text-[15px] ${view === v.key ? "font-bold shadow-[inset_0_-2px_0_#000]" : "text-[#6E6B62]"}`}
              >
                {v.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => create(view === "day" ? anchor : today >= start && today <= end ? today : start)} className="h-10 rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white">
            수업 등록
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-[#5E5B52]">
        <span>
          수업 <b className="text-black">{counts.lessons}</b>
        </span>
        {counts.noReport ? (
          <span>
            리포트 안 보낸 수업 <b className="text-black">{counts.noReport}</b>
          </span>
        ) : null}
        {counts.clashes ? (
          <span>
            <span className="underline decoration-wavy underline-offset-[3px]" style={{ textDecorationColor: PEN }}>
              시간 겹침
            </span>{" "}
            <b className="text-black">{counts.clashes}</b>
          </span>
        ) : null}
        <span className="flex items-center gap-[6px]">
          <span className="inline-block h-[12px] w-[16px] rounded-[3px] border-[1.5px] border-[#3A6FB0] bg-[#D9E9FB]" aria-hidden="true" />
          고정
          <span className="ml-2 inline-block h-[12px] w-[16px] rounded-[3px] border-[1.5px] border-dashed border-[#3A6FB0] bg-[#D9E9FB]" aria-hidden="true" />
          변동·보강
          <span className="ml-2 line-through decoration-2" style={{ textDecorationColor: PEN }}>
            취소
          </span>
        </span>
        <label className="flex items-center gap-[6px]">
          <input type="checkbox" checked={showDue} onChange={(e) => setShowDue(e.target.checked)} className="h-4 w-4 accent-black" />
          마감·시험 같이 보기 ({counts.dues})
        </label>
      </div>

      {error ? (
        <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
          {error}
        </p>
      ) : null}

      {view === "month" ? (
        <MonthGrid days={days} anchor={anchor} today={today} byDay={byDay} showNames={who === null} onDay={(d) => { setAnchor(d); setView("day"); }} onEmpty={(d) => create(d)} onItem={(k) => { setPanelStart(null); setOpenKey(k); }} />
      ) : (
        <TimeGrid days={view === "day" ? [anchor] : days} today={today} byDay={byDay} showNames={who === null} onEmpty={create} onItem={(k) => { setPanelStart(null); setOpenKey(k); }} onDayTitle={(d) => { setAnchor(d); setView("day"); }} />
      )}

      {items && view === "day" && !(byDay[anchor] ?? []).length ? (
        <p className="m-0 text-[15px] text-[#4A4A4A]">이 날은 수업이 없어요. 시간 칸을 누르면 수업을 넣을 수 있어요.</p>
      ) : null}

      {seed ? (
        <LessonCreateDialog
          seed={seed}
          students={students}
          lockStudent={studentId !== null}
          onClose={() => setSeed(null)}
          onCreated={(key) => {
            setSeed(null);
            refresh(key);
          }}
        />
      ) : null}

      {open ? (
        <LessonPanel
          item={open}
          students={students}
          inStudentScreen={studentId !== null}
          start={panelStart}
          onStart={setPanelStart}
          onClose={() => {
            setOpenKey(null);
            setPanelStart(null);
          }}
          onChanged={(nextKey) => refresh(nextKey)}
          onMakeup={(it) => setSeed({ date: it.date, start: it.start ?? "18:00", end: it.end ?? "20:00", studentId: it.student_id, mode: "makeup", makeupFor: it.key })}
        />
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ month */

function MonthGrid({
  days,
  anchor,
  today,
  byDay,
  showNames,
  onDay,
  onEmpty,
  onItem,
}: {
  days: string[];
  anchor: string;
  today: string;
  byDay: Record<string, CalItem[]>;
  showNames: boolean;
  onDay: (d: string) => void;
  onEmpty: (d: string) => void;
  onItem: (key: string) => void;
}) {
  const month = anchor.slice(0, 7);
  return (
    <div className="border-t-2 border-black">
      <div className="grid grid-cols-7 border-b border-[#ECE8DC] text-[12px] text-[#6E6B62]">
        {["월", "화", "수", "목", "금", "토", "일"].map((w, i) => (
          <div key={w} className={`px-2 py-2 ${i === 6 ? "text-[#D63A1E]" : ""}`}>
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d, idx) => {
          const list = byDay[d] ?? [];
          const inMonth = d.startsWith(month);
          const lessons = list.filter((i) => i.kind === "lesson");
          const others = list.filter((i) => i.kind !== "lesson");
          const shown = [...lessons, ...others];
          return (
            <div
              key={d}
              className={`group relative flex min-h-[72px] cursor-cell flex-col gap-[2px] border-b border-[#ECE8DC] px-1 pb-2 pt-1 md:min-h-[124px] md:px-2 ${idx % 7 ? "border-l" : ""}`}
              onClick={(e: MouseEvent) => {
                if (e.target !== e.currentTarget) return;
                if (window.matchMedia("(min-width: 768px)").matches) onEmpty(d);
                else onDay(d);
              }}
            >
              <button
                type="button"
                onClick={() => onDay(d)}
                aria-label={`${d} 하루 보기`}
                className={`self-start text-[15px] font-semibold tabular-nums leading-7 ${inMonth ? "text-black" : "text-[#BDB9AE]"}`}
              >
                <span className={d === today ? "v2-hl" : ""}>{Number(d.slice(8))}</span>
              </button>
              <div className="hidden flex-col md:flex">
                {shown.slice(0, 5).map((i) => (
                  <MonthLine key={i.key} i={i} showName={showNames} onClick={() => onItem(i.key)} />
                ))}
                {shown.length > 5 ? (
                  <button type="button" onClick={() => onDay(d)} className="self-start text-[12px] text-[#6E6B62] underline underline-offset-2">
                    {shown.length - 5}개 더
                  </button>
                ) : null}
              </div>
              <button type="button" onClick={() => onDay(d)} className="flex flex-wrap gap-[3px] md:hidden" aria-label={`${d} 수업 ${lessons.length}개`}>
                {lessons.slice(0, 4).map((i) => (
                  <span key={i.key} className={`h-[8px] w-[8px] rounded-full ${live(i) ? "" : "opacity-40"}`} style={{ background: tint(i.student_id).bg, boxShadow: `inset 0 0 0 1px ${tint(i.student_id).line}` }} />
                ))}
                {others.length ? <span className="h-[7px] w-[7px] border border-black" /> : null}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One line in a month cell: time + name, written like a planner entry. */
function MonthLine({ i, showName, onClick }: { i: CalItem; showName: boolean; onClick: () => void }) {
  const base = "flex min-h-[22px] items-baseline gap-[5px] truncate text-left text-[12px] leading-[1.5] hover:underline";
  if (i.kind === "due")
    return (
      <button type="button" onClick={onClick} className={`${base} text-[#5E5B52]`}>
        <span className="inline-block h-[9px] w-[9px] flex-none translate-y-[1px] border border-[#5E5B52]" aria-hidden="true" />
        <span className="truncate">
          {i.series ? `${i.series} ` : ""}
          {showName ? `${i.student_name} ` : ""}
          {i.title}
        </span>
      </button>
    );
  if (i.kind === "exam")
    return (
      <button type="button" onClick={onClick} className={`${base} font-semibold`}>
        <span className="v2-hl truncate">
          시험 {showName ? `${i.student_name} ` : ""}
          {i.title}
        </span>
      </button>
    );
  const dead = !live(i);
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${base} ${dead ? "text-[#A8A49A] line-through decoration-[1.5px]" : ""}`}
      style={dead ? { textDecorationColor: PEN } : undefined}
    >
      <span className="flex-none tabular-nums text-[#6E6B62]">{i.start}</span>
      <span
        className={`truncate rounded-[3px] px-[4px] ${dead ? "" : "font-semibold"} ${i.conflict && !dead ? "underline decoration-wavy decoration-[#D63A1E] decoration-[1.5px] underline-offset-2" : ""}`}
        style={dead ? undefined : { background: tint(i.student_id).bg, boxShadow: i.fixed ? undefined : `inset 0 0 0 1px ${tint(i.student_id).line}` }}
      >
        {showName ? i.student_name : i.title}
      </span>
      {!i.fixed && !dead ? <span className="flex-none text-[11px] text-[#6E6B62]">{i.type_label}</span> : null}
      {i.report === "published" ? <span className="flex-none" style={{ color: PEN_OK }} aria-label="리포트 보냄">✓</span> : null}
    </button>
  );
}

/* ------------------------------------------------------------------ week / day */

function useNowMinutes() {
  const read = () => {
    const now = new Date(Date.now() + 9 * 3600_000); // KST
    return { day: now.toISOString().slice(0, 10), min: now.getUTCHours() * 60 + now.getUTCMinutes() };
  };
  const [now, setNow] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setNow(read()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function TimeGrid({
  days,
  today,
  byDay,
  showNames,
  onEmpty,
  onItem,
  onDayTitle,
}: {
  days: string[];
  today: string;
  byDay: Record<string, CalItem[]>;
  showNames: boolean;
  onEmpty: (d: string, start: string) => void;
  onItem: (key: string) => void;
  onDayTitle: (d: string) => void;
}) {
  const now = useNowMinutes();
  const timed = days.flatMap((d) => (byDay[d] ?? []).filter((i) => i.kind === "lesson"));
  const first = Math.min(9, ...timed.map((i) => Math.floor(toMin(i.start ?? "09:00") / 60)));
  const last = Math.max(23, ...timed.map((i) => Math.ceil(toMin(i.end ?? "23:00") / 60)));
  const hours = Array.from({ length: last - first }, (_, k) => first + k);
  const single = days.length === 1;
  const cols = { gridTemplateColumns: `48px repeat(${days.length}, minmax(0, 1fr))` };
  const hasTop = days.some((d) => (byDay[d] ?? []).some((i) => i.kind !== "lesson"));

  const pick = (e: MouseEvent<HTMLDivElement>, d: string) => {
    if (e.target !== e.currentTarget) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const m = first * 60 + Math.floor(y / HOUR_PX / 0.5) * 30;
    onEmpty(d, toHm(Math.max(0, Math.min(m, 23 * 60))));
  };

  return (
    <div className="overflow-x-auto">
      <div className={single ? "" : "min-w-[760px]"}>
        <div className="grid border-b-2 border-black" style={cols}>
          <div />
          {days.map((d) => {
            const dd = dayOfDate(d);
            return (
              <button key={d} type="button" onClick={() => onDayTitle(d)} className="flex items-baseline gap-[6px] px-2 pb-2 pt-1 text-left">
                <span className={`text-[22px] font-semibold tabular-nums leading-none tracking-[-0.03em] ${d === today ? "v2-hl" : ""}`}>{dd.d}</span>
                <span className={`text-[13px] ${dd.wd === 0 ? "text-[#D63A1E]" : "text-[#6E6B62]"}`}>{weekdayName(dd.wd)}</span>
              </button>
            );
          })}
        </div>
        {hasTop ? (
          <div className="grid border-b border-[#ECE8DC]" style={cols}>
            <div className="pr-2 pt-[6px] text-right text-[11px] text-[#8A877D]">마감</div>
            {days.map((d, idx) => (
              <div key={d} className={`flex min-h-[30px] flex-col px-[6px] py-[3px] ${idx ? "border-l border-[#ECE8DC]" : "border-l border-[#ECE8DC]"}`}>
                {(byDay[d] ?? [])
                  .filter((i) => i.kind !== "lesson")
                  .map((i) => (
                    <MonthLine key={i.key} i={i} showName={showNames} onClick={() => onItem(i.key)} />
                  ))}
              </div>
            ))}
          </div>
        ) : null}
        <div className="grid border-b border-[#ECE8DC]" style={cols}>
          <div>
            {hours.map((h) => (
              <div key={h} className="relative pr-2 text-right text-[11px] tabular-nums text-[#8A877D]" style={{ height: HOUR_PX }}>
                <span className="relative -top-[7px]">{h === first ? "" : `${h}시`}</span>
              </div>
            ))}
          </div>
          {days.map((d) => {
            const list = (byDay[d] ?? []).filter((i) => i.kind === "lesson");
            const lane = lanes(list.filter(live));
            const nowTop = d === now.day && now.min >= first * 60 && now.min <= last * 60 ? ((now.min - first * 60) / 60) * HOUR_PX : null;
            return (
              <div
                key={d}
                role="presentation"
                className="relative cursor-cell border-l border-[#ECE8DC]"
                style={{
                  height: hours.length * HOUR_PX,
                  backgroundImage: "linear-gradient(to bottom, #ECE8DC 1px, transparent 1px)",
                  backgroundSize: `100% ${HOUR_PX}px`,
                }}
                onClick={(e) => pick(e, d)}
              >
                {hours.map((h, k) => (
                  <div key={h} className="pointer-events-none absolute left-0 right-0 border-t border-dotted border-[#E3DFD3]" style={{ top: k * HOUR_PX + HOUR_PX / 2 }} aria-hidden="true" />
                ))}
                {list.map((i) => {
                  const top = ((toMin(i.start ?? "00:00") - first * 60) / 60) * HOUR_PX;
                  const h = Math.max(28, ((toMin(i.end ?? i.start ?? "00:00") - toMin(i.start ?? "00:00")) / 60) * HOUR_PX - 3);
                  const l = lane[i.key] ?? { lane: 0, of: 1 };
                  const dead = !live(i);
                  const done = i.status === "completed";
                  const t = tint(i.student_id);
                  return (
                    <button
                      key={i.key}
                      type="button"
                      onClick={() => onItem(i.key)}
                      className={`absolute flex flex-col overflow-hidden px-[7px] py-[4px] text-left leading-[1.35] ${dead ? "" : "rounded-[4px] hover:brightness-[0.97]"}`}
                      style={{
                        top: top + 1,
                        height: h,
                        left: dead ? "3px" : `calc(${(l.lane / l.of) * 100}% + 3px)`,
                        width: dead ? "calc(100% - 6px)" : `calc(${100 / l.of}% - 6px)`,
                        background: dead ? undefined : done ? "#F4F2EC" : t.bg,
                        border: dead ? "none" : `1.5px ${i.fixed ? "solid" : "dashed"} ${done ? "#B5B1A6" : t.line}`,
                        zIndex: dead ? 1 : 2,
                      }}
                      aria-label={`${i.student_name} ${i.start}–${i.end} ${i.type_label ?? ""} ${i.status_label ?? ""}`}
                    >
                      {dead ? (
                        <span className="truncate text-[12px] text-[#A8A49A]">
                          <span className="line-through decoration-[1.5px]" style={{ textDecorationColor: PEN }}>
                            {i.start} {showNames ? i.student_name : i.title}
                          </span>{" "}
                          {i.status === "rescheduled" ? "옮김" : (i.memo ?? "취소").split(":")[0]}
                        </span>
                      ) : (
                        <>
                          <span className={`flex items-baseline justify-between gap-1 text-[11px] tabular-nums ${done ? "text-[#8A877D]" : "text-[#5E5B52]"}`}>
                            <span>
                              {i.start}–{i.end}
                            </span>
                            {done ? <span style={{ color: PEN_OK }} aria-label="완료">✓</span> : null}
                          </span>
                          <span className={`truncate text-[13px] font-bold ${done ? "text-[#5E5B52]" : ""} ${i.conflict ? "underline decoration-wavy decoration-[#D63A1E] decoration-[1.5px] underline-offset-[3px]" : ""}`}>
                            {showNames ? i.student_name : i.title}
                          </span>
                          {h > 44 ? (
                            <span className="truncate text-[11px] text-[#5E5B52]">
                              {!i.fixed ? `${i.type_label} ` : ""}
                              {i.report === "published" ? <span className="v2-hl text-black">리포트</span> : i.report === "draft" ? "리포트 쓰는 중" : ""}
                              {i.homework ? ` 숙제 ${i.homework}` : ""}
                            </span>
                          ) : null}
                        </>
                      )}
                    </button>
                  );
                })}
                {nowTop !== null ? (
                  <div className="pointer-events-none absolute left-0 right-0 z-[3]" style={{ top: nowTop }} aria-hidden="true">
                    <div className="h-[2px]" style={{ background: PEN }} />
                    <div className="absolute -left-[4px] -top-[3px] h-[8px] w-[8px] rounded-full" style={{ background: PEN }} />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
