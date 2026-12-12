"use client";

import { useEffect, useState } from "react";
import { roster, type StudentPick } from "@/lib/v2/api";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { LessonCalendar } from "@/components/v2/calendar/lesson-calendar";
import { PendingBoardsNotice } from "@/components/v2/boards/class-materials-board";

/** 관리자 메인: 모든 학생의 수업 캘린더. 수업을 누르면 리포트·숙제·일정을 바로 다뤄요. */
export default function V2TeacherHome() {
  const admin = useAdminSession();
  const [students, setStudents] = useState<StudentPick[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!admin) return;
    roster.picks().then(setStudents).catch(() => undefined);
  }, [admin]);

  if (!admin) return null;

  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="calendar" students={students} studentFilter={null} refreshKey={refreshKey} />
      <main className="min-w-0 flex-[999_1_560px] px-4 pb-12 pt-5 md:px-8 md:pt-[26px]">
        <h1 className="sr-only">수업 캘린더</h1>
        <PendingBoardsNotice refreshKey={refreshKey} />
        <LessonCalendar students={students} initialView="week" onChanged={() => setRefreshKey((k) => k + 1)} />
      </main>
    </div>
  );
}
