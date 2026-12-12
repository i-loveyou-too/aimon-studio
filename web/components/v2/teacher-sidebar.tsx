"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clearAdmin } from "@/lib/storage";
import { mock, v2, type StudentPick } from "@/lib/v2/api";
import { AimonLogo } from "@/components/v2/logo";
import { tint } from "@/components/v2/calendar/cal-utils";
import { Toaster } from "@/components/v2/toast";
import { QuickSwitcher } from "@/components/v2/quick-switcher";
import { ASSISTANT_OPEN, AssistantSheet } from "@/components/v2/assistant-sheet";

type Key = "calendar" | "students" | "assignments" | "lessons" | "reports" | "mock" | "exams" | "textbooks";

/** Which tab of the 학생 화면 matches the screen the teacher is on. */
const TAB_FOR: Record<Key, string> = {
  calendar: "calendar",
  students: "home",
  assignments: "assignments",
  lessons: "lessons",
  reports: "reports",
  mock: "mock",
  exams: "exams",
  textbooks: "textbooks",
};

/**
 * Left column shared by every teacher screen; on narrow screens it becomes a top bar with a
 * sideways-scrolling menu and a student dropdown. Picking a student opens that student's screen
 * (학생 → 기능), on the tab that matches where the teacher was. Counts refresh with refreshKey.
 */
export function TeacherSidebar({
  active,
  students,
  studentFilter,
  onStudentFilter,
  refreshKey = 0,
  studentTab,
}: {
  active: Key;
  students: StudentPick[];
  studentFilter: number | null;
  /** Kept for older callers; picking a student now opens the 학생 화면. */
  onStudentFilter?: (id: number | null) => void;
  refreshKey?: number;
  /** In the 학생 화면: keep this tab when switching to another student. */
  studentTab?: string;
}) {
  const router = useRouter();
  const [toReview, setToReview] = useState(0);
  const [toWrite, setToWrite] = useState(0);
  const [toGrade, setToGrade] = useState(0);

  useEffect(() => {
    v2.admin
      .assignments()
      .then((rows) => setToReview(rows.filter((r) => r.status === "review").length))
      .catch(() => undefined);
    v2.admin
      .lessonList()
      .then((rows) => setToWrite(rows.filter((r) => r.feedback_state === "none" && Date.parse(r.ends_at) < Date.now()).length))
      .catch(() => undefined);
    mock
      .attempts()
      .then((rows) => setToGrade(rows.filter((r) => r.status === "submitted").length))
      .catch(() => undefined);
  }, [refreshKey]);

  const item = (key: Key, href: string, label: string, count: number) => {
    const on = active === key;
    return (
      <Link
        key={key}
        href={href}
        aria-current={on ? "page" : undefined}
        className={`flex h-10 flex-none items-center justify-between gap-2 whitespace-nowrap rounded-lg px-[10px] ${on ? "bg-[#F2F2F2] font-bold" : "text-[#333] hover:bg-[#F7F7F7]"}`}
      >
        {label}
        {count ? <span className="rounded-md bg-[#FFD60A] px-[7px] py-px text-[13px] font-bold text-black">{count}</span> : null}
      </Link>
    );
  };

  const openStudent = (id: number | null) => {
    if (id === null) return;
    router.push(`/v2/teacher/students/${id}?tab=${studentTab ?? TAB_FOR[active]}`);
  };

  const logout = () => {
    clearAdmin();
    router.replace("/v2/teacher/login");
  };

  return (
    <aside className="sticky top-0 z-20 flex w-full flex-col gap-3 border-b border-[#E8E8E8] bg-white px-3 pb-3 pt-3 md:static md:w-auto md:min-w-[200px] md:max-w-[228px] md:flex-[1_1_210px] md:gap-[26px] md:border-b-0 md:border-r md:py-5">
      <Toaster />
      <QuickSwitcher />
      <AssistantSheet students={students} studentId={studentFilter} />
      <div className="flex items-center justify-between px-[10px]">
        <AimonLogo />
        <span className="flex items-center gap-1 md:hidden">
          <button type="button" onClick={() => window.dispatchEvent(new Event(ASSISTANT_OPEN))} className="h-9 rounded-full bg-black px-3 text-[13px] font-semibold text-white">
            맡기기
          </button>
          <button type="button" aria-label="학생·메뉴 찾기" onClick={() => window.dispatchEvent(new Event("v2-quick-open"))} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-[#F3F1EA]">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4 4" />
            </svg>
          </button>
          <button type="button" onClick={logout} className="h-9 text-[13px] text-[#4A4A4A] underline underline-offset-4">
            로그아웃
          </button>
        </span>
      </div>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event(ASSISTANT_OPEN))}
        className="mx-[10px] hidden h-10 items-center justify-between gap-2 whitespace-nowrap rounded-[10px] bg-black px-3 text-[14px] font-semibold text-white md:flex"
      >
        AIMON에게 맡기기
        <kbd className="rounded border border-white/30 px-[5px] text-[11px] font-sans font-normal">⌘J</kbd>
      </button>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new Event("v2-quick-open"))}
        className="mx-[10px] -mt-1 hidden h-10 items-center justify-between rounded-[10px] border border-[#E2DFD6] bg-[#FBFAF6] px-3 text-[14px] text-[#6E6B62] hover:border-[#BDB9AE] md:flex"
      >
        학생·메뉴 찾기
        <kbd className="rounded border border-[#E2DFD6] bg-white px-[5px] text-[11px] font-sans">⌘K</kbd>
      </button>
      <nav aria-label="메뉴" className="-mx-3 flex gap-[2px] overflow-x-auto px-3 text-[15px] md:mx-0 md:flex-col md:overflow-visible md:px-0">
        {item("calendar", "/v2/teacher", "캘린더", 0)}
        {item("students", "/v2/teacher/students", "학생", 0)}
        {item("assignments", "/v2/teacher/assignments", "과제 업무함", toReview)}
        {item("lessons", "/v2/teacher/lessons", "수업 기록", toWrite)}
        {item("mock", "/v2/teacher/mock", "모의고사", toGrade)}
        {item("exams", "/v2/teacher/exam-dates", "시험일", 0)}
        {item("textbooks", "/v2/teacher/textbooks", "교재 자료실", 0)}
        {item("reports", "/v2/teacher/reports", "기간 리포트", 0)}
        <Link href="/admin" className="flex h-10 flex-none items-center whitespace-nowrap rounded-lg px-[10px] text-[#333] hover:bg-[#F7F7F7]">
          진도표 (이전 화면)
        </Link>
      </nav>

      {students.length ? (
        <>
          <label className="flex items-center gap-2 px-[10px] md:hidden">
            <span className="flex-none text-[13px] font-semibold text-[#5C5C5C]">학생</span>
            <select
              value={studentFilter ?? ""}
              onChange={(e) => openStudent(e.target.value ? Number(e.target.value) : null)}
              className="h-10 min-w-0 flex-1 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px]"
            >
              <option value="">학생 고르기</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.grade}
                  {s.status === "paused" ? " (휴원)" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="hidden flex-col gap-[2px] text-[14px] md:flex">
            <h2 className="m-0 px-[10px] pb-[6px] text-[13px] font-semibold text-[#5C5C5C]">학생 바로 가기</h2>
            {students.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => openStudent(s.id)}
                aria-pressed={studentFilter === s.id}
                className={`flex h-9 items-center justify-between gap-2 rounded-lg px-[10px] text-left ${studentFilter === s.id ? "bg-[#F2F2F2] font-semibold" : "text-[#333]"}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="h-[10px] w-[10px] flex-none rounded-full" style={{ background: tint(s.id).bg, boxShadow: `inset 0 0 0 1px ${tint(s.id).line}` }} aria-hidden="true" />
                  <span className="truncate">{s.name}</span>
                </span>
                <span className="flex-none text-[13px] font-normal text-[#6E6E6E]">
                  {s.status === "paused" ? "휴원 " : ""}
                  {s.grade}
                </span>
              </button>
            ))}
          </div>
        </>
      ) : null}

      <div className="mt-auto hidden items-center justify-between border-t border-[#E8E8E8] px-[10px] pt-[14px] text-[14px] md:flex">
        <b>림쌤</b>
        <button type="button" onClick={logout} className="h-9 text-[13px] text-[#4A4A4A] underline underline-offset-4">
          로그아웃
        </button>
      </div>
    </aside>
  );
}
