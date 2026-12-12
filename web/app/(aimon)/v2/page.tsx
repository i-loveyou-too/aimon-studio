"use client";

import { useState } from "react";
import { useStudentSession } from "@/lib/v2/session";
import { AimonLogo } from "@/components/v2/logo";
import { StudentNav } from "@/components/v2/student-nav";
import { AddScheduleSheet } from "@/components/v2/add-schedule-sheet";
import { DaySection, FocusSection, TasksSection, WeekSection, useTasks, useWeek } from "@/components/v2/home-blocks";

export default function V2HomePage() {
  const student = useStudentSession();
  const w = useWeek(student?.id);
  const t = useTasks(student?.id);
  const [adding, setAdding] = useState(false);
  const error = t.error || w.error;

  if (!student) return null;

  return (
    <main className="mx-auto min-h-screen max-w-[480px] pb-28">
      <header className="flex items-center justify-between pl-5 pr-2 pt-[10px]">
        <AimonLogo />
        <button
          type="button"
          aria-label="공부 시간 추가"
          onClick={() => setAdding(true)}
          className="flex h-11 w-11 items-center justify-center"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </header>

      <FocusSection student={student} focus={t.focus} error={error} dday={t.dday} setDday={t.setDday} />
      <WeekSection week={w.week} selected={w.selected} setSelected={w.setSelected} setWeekStart={w.setWeekStart} />
      <DaySection week={w.week} day={w.day} setAdding={setAdding} />
      <TasksSection tasks={t.tasks} />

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

      <StudentNav />
    </main>
  );
}
