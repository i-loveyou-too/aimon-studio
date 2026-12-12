"use client";
// The student home, split into independent blocks. app/(aimon)/v2/page.tsx composes the sections exactly as before;
// each *Block loads its own data so STUDIO's Builder can place it anywhere (see app/(aimon)/v2/embed).

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { dday as ddayApi, v2, type Assignment, type Dday, type Week } from "@/lib/v2/api";
import { addDays, dayOfDate, dueText, objectParticle, shortTitle, weekdayName } from "@/lib/v2/format";
import { DdayCard } from "@/components/v2/dday-card";
import { TaskRow } from "@/components/v2/task-row";
import { AddScheduleSheet } from "@/components/v2/add-schedule-sheet";

type Who = { id: number; name: string };

export function weekTitle(start: string): string {
  const { m, d } = dayOfDate(start);
  const nth = Math.floor((d - 1) / 7) + 1;
  const names = ["첫째", "둘째", "셋째", "넷째", "다섯째"];
  return `${m}월 ${names[nth - 1] ?? `${nth}번째`} 주`;
}

export function Hero({ name, focus }: { name: string; focus: Assignment | undefined }) {
  if (!focus) {
    return <h1 className="m-0 text-[26px] font-bold leading-[1.4] tracking-[-0.035em]">{name}님, 지금 낼 과제를<br />모두 냈어요</h1>;
  }
  const t = shortTitle(focus.title);
  const josa = objectParticle(t);
  let line2: string;
  if (focus.status === "late") line2 = `${t}${josa} 아직 안 냈어요`;
  else if (focus.status === "resubmit") line2 = `${t}${josa} 다시 내 주세요`;
  else line2 = `${t}${josa} 제출해야 해요`;
  const line1 =
    focus.status === "late"
      ? `${name}님, 마감이 ${focus.late_days ?? 1}일 지난`
      : focus.status === "resubmit"
      ? `${name}님, 림쌤이 확인했는데`
      : `${name}님, ${dueText(focus.due_at)}까지`;
  return (
    <h1 className="m-0 text-[26px] font-bold leading-[1.4] tracking-[-0.035em] [text-wrap:pretty]">
      {line1}
      <br />
      {line2}
    </h1>
  );
}

export function FocusSection({ student, focus, error, dday, setDday }: {
  student: Who; focus: Assignment | undefined; error: string; dday: Dday | null; setDday: (d: Dday | null) => void;
}) {
  return (
    <section className="flex flex-col gap-5 px-5 pb-7 pt-5">
      <Hero name={student.name} focus={focus} />
      {focus && !(focus.kind === "mock" && focus.mock_ready === false) ? (
        <Link
          href={focus.kind === "mock" ? `/v2/mock/${focus.id}` : focus.lesson_id ? `/v2/lesson/${focus.lesson_id}#a-${focus.id}` : `/v2/assignments#a-${focus.id}`}
          className="flex h-[54px] items-center justify-center rounded-[14px] bg-black text-[17px] font-semibold text-white"
        >
          {shortTitle(focus.title)} {focus.status === "resubmit" ? "다시 내기" : "제출하기"}
        </Link>
      ) : focus ? <p className="m-0 rounded-xl bg-[#F5F4EF] px-4 py-3 text-[14px] leading-[1.55] text-[#4A4A4A]">모의고사 시험지를 기다리고 있어요. 선생님이 연결하면 응시할 수 있어요.</p> : null}
      {error ? <p className="text-[15px] text-[#B33F00]">{error}</p> : null}
      {dday ? <DdayCard studentId={student.id} data={dday} onChange={setDday} /> : null}
    </section>
  );
}

export function WeekSection({ week, selected, setSelected, setWeekStart }: {
  week: Week | null; selected: string | null; setSelected: (d: string) => void; setWeekStart: (d: string) => void;
}) {
  return (
    <section aria-label="주간 캘린더" className="border-t-8 border-[#F4F4F4] px-3">
      <div className="flex items-center justify-between pb-2 pl-2 pr-1 pt-[14px]">
        <h2 className="m-0 text-[17px] font-bold">{week ? weekTitle(week.start) : " "}</h2>
        <span className="flex">
          <button
            type="button"
            aria-label="이전 주"
            onClick={() => week && setWeekStart(addDays(week.start, -7))}
            className="flex h-11 w-11 items-center justify-center"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#4A4A4A" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
          <button
            type="button"
            aria-label="다음 주"
            onClick={() => week && setWeekStart(addDays(week.start, 7))}
            className="flex h-11 w-11 items-center justify-center"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#4A4A4A" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
          </button>
        </span>
      </div>
      <div className="grid grid-cols-7">
        {(week?.days ?? []).map((d) => {
          const { d: dn, wd } = dayOfDate(d.date);
          const isSel = d.date === selected;
          const isToday = d.date === week?.today;
          const sunday = wd === 0;
          return (
            <button
              key={d.date}
              type="button"
              onClick={() => setSelected(d.date)}
              aria-pressed={isSel}
              aria-label={`${dayOfDate(d.date).m}월 ${dn}일 ${weekdayName(wd)}요일`}
              className="flex min-h-[80px] flex-col items-center gap-[6px] pb-3 pt-[2px]"
            >
              <span className={`text-[13px] ${isToday ? "text-black" : sunday ? "text-[#B33F00]" : "text-[#5C5C5C]"}`}>
                {isToday ? "오늘" : weekdayName(wd)}
              </span>
              <span
                className={`flex h-[38px] w-[38px] items-center justify-center rounded-full text-[17px] ${
                  isSel
                    ? "bg-[#FFD60A] font-bold text-black"
                    : isToday
                    ? "font-bold shadow-[inset_0_0_0_1.5px_#000]"
                    : sunday
                    ? "font-medium text-[#B33F00]"
                    : "font-medium"
                }`}
              >
                {dn}
              </span>
              <span className="flex h-[6px] gap-[3px]">
                {d.has_lesson ? <span className="h-[6px] w-[6px] rounded-full bg-black" /> : null}
                {d.has_due ? <span className="h-[6px] w-[6px] rounded-full bg-[#F26B1D]" /> : null}
                {d.has_exam ? <span className="h-[6px] w-[6px] rounded-full shadow-[inset_0_0_0_1.5px_#000]" /> : null}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex gap-4 px-2 pb-4 text-[13px] text-[#4A4A4A]">
        <span className="flex items-center gap-[6px]"><span className="h-[6px] w-[6px] rounded-full bg-black" />수업</span>
        <span className="flex items-center gap-[6px]"><span className="h-[6px] w-[6px] rounded-full bg-[#F26B1D]" />과제 마감</span>
        <span className="flex items-center gap-[6px]"><span className="h-[6px] w-[6px] rounded-full shadow-[inset_0_0_0_1.5px_#000]" />시험</span>
      </div>
    </section>
  );
}

export function DaySection({ week, day, setAdding }: {
  week: Week | null; day: Week["days"][number] | undefined; setAdding: (b: boolean) => void;
}) {
  return (
    <section className="px-5 pb-3 pt-2">
      {day ? (
        <>
          <h2 className="m-0 pb-1 pt-3 text-[17px] font-bold">
            {day.date === week?.today ? "오늘, " : ""}
            {dayOfDate(day.date).m}월 {dayOfDate(day.date).d}일 {weekdayName(dayOfDate(day.date).wd)}요일
          </h2>
          {day.items.length ? (
            <ul className="m-0 list-none p-0">
              {day.items.map((it, i) => {
                const body = (
                  <>
                    <span className="flex w-12 flex-none flex-col gap-[2px] text-[15px] leading-[1.3]">
                      <span className="font-semibold">{it.start || "하루"}</span>
                      {it.end ? <span className="text-[14px] text-[#6E6E6E]">{it.end}</span> : null}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="text-[16px] font-semibold leading-[1.35]">{it.title}</span>
                      {it.note ? <span className="text-[14px] leading-[1.45] text-[#4A4A4A]">{it.note}</span> : null}
                    </span>
                  </>
                );
                return (
                  <li key={`${it.kind}-${it.start}-${i}`} className="border-b border-[#EFEFEF]">
                    {it.lesson_id ? (
                      <Link href={`/v2/lesson/${it.lesson_id}`} className="flex min-h-[44px] items-start gap-4 py-4">
                        {body}
                        <span className="flex flex-none items-center gap-[2px] self-center text-[14px] font-semibold">
                          수업 보기
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                        </span>
                      </Link>
                    ) : (
                      <div className="flex items-start gap-4 py-4">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="flex flex-col items-start gap-3 pb-6 pt-5">
              <p className="m-0 text-[15px] text-[#4A4A4A]">이날은 일정이 없어요. 공부할 시간을 정해 두면 캘린더에 함께 보여요.</p>
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="h-11 rounded-xl border border-[#D9D9D9] bg-white px-4 text-[15px] font-semibold"
              >
                공부 시간 추가
              </button>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}

export function TasksSection({ tasks }: { tasks: Assignment[] }) {
  return (
    <section className="border-t-8 border-[#F4F4F4] px-5 pb-5 pt-2">
      <h2 className="m-0 pb-1 pt-[18px] text-[17px] font-bold">진행 중인 과제</h2>
      {tasks.length ? (
        <ul className="m-0 list-none p-0">
          {tasks.map((a, i) => (
            <TaskRow key={a.id} a={a} last={i === tasks.length - 1} />
          ))}
        </ul>
      ) : (
        <p className="py-5 text-[15px] text-[#4A4A4A]">남은 과제가 없어요. 새 과제가 나오면 여기에 보여요.</p>
      )}
    </section>
  );
}

/** Week + selected day + 공부 시간 추가, loading its own week. */
export function useWeek(studentId: number | undefined) {
  const [week, setWeek] = useState<Week | null>(null);
  const [weekStart, setWeekStart] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const loadWeek = useCallback(
    async (start?: string) => {
      if (!studentId) return;
      try {
        const w = await v2.week(studentId, start);
        setWeek(w);
        setSelected((prev) => {
          if (prev && w.days.some((d) => d.date === prev)) return prev;
          return w.days.some((d) => d.date === w.today) ? w.today : w.start;
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : "일정을 불러오지 못했어요.");
      }
    },
    [studentId],
  );
  useEffect(() => {
    loadWeek(weekStart);
  }, [loadWeek, weekStart]);
  const day = week?.days.find((d) => d.date === selected);
  return { week, setWeekStart, selected, setSelected, day, loadWeek, error, setError };
}

export function useTasks(studentId: number | undefined) {
  const [tasks, setTasks] = useState<Assignment[]>([]);
  const [dday, setDday] = useState<Dday | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!studentId) return;
    v2.assignments(studentId)
      .then(setTasks)
      .catch((e) => setError(e instanceof Error ? e.message : "과제를 불러오지 못했어요."));
    // The D-DAY card is extra: if it fails, the rest of home still works.
    ddayApi.get(studentId).then(setDday).catch(() => setDday(null));
  }, [studentId]);
  const focus = useMemo(() => tasks.find((t) => t.status !== "review"), [tasks]);
  return { tasks, dday, setDday, focus, error, setError };
}

export function HomeFocusBlock({ student }: { student: Who }) {
  const t = useTasks(student.id);
  return <FocusSection student={student} focus={t.focus} error={t.error} dday={t.dday} setDday={t.setDday} />;
}

export function WeekBlock({ student }: { student: Who }) {
  const w = useWeek(student.id);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <WeekSection week={w.week} selected={w.selected} setSelected={w.setSelected} setWeekStart={w.setWeekStart} />
      <DaySection week={w.week} day={w.day} setAdding={setAdding} />
      {w.error ? <p className="px-5 text-[15px] text-[#B33F00]">{w.error}</p> : null}
      {adding && w.selected ? (
        <AddScheduleSheet
          studentId={student.id}
          date={w.selected}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            w.loadWeek(w.week?.start);
          }}
        />
      ) : null}
    </>
  );
}

export function TasksBlock({ student }: { student: Who }) {
  const t = useTasks(student.id);
  return <TasksSection tasks={t.tasks} />;
}
