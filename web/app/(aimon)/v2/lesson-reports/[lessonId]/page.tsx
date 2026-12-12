"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { v2, type LessonReport } from "@/lib/v2/api";
import { longDateTime } from "@/lib/v2/format";
import { useStudentSession } from "@/lib/v2/session";
import { HandCircle, HandStar, HandX } from "@/components/v2/hand";
import { PenText } from "@/components/v2/feedback-note";
import { ClassBoardsSection } from "@/components/v2/class-boards";
import { BackButton } from "@/components/v2/back-button";

function Note({ icon, label, children }: { icon: React.ReactNode; label: string; children: string | null }) {
  if (!children) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-[#E6E6E6] py-5">
      <h2 className="m-0 flex items-center gap-2 text-[16px] font-semibold">{icon}{label}</h2>
      <p className="m-0 whitespace-pre-wrap break-words pl-7 text-[15px] leading-[1.7]"><PenText text={children} /></p>
    </section>
  );
}

export default function V2LessonReportPage() {
  const params = useParams<{ lessonId: string }>();
  const student = useStudentSession();
  const [report, setReport] = useState<LessonReport | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!student) return;
    v2.lessonReport(student.id, Number(params.lessonId))
      .then(setReport)
      .catch((e) => setError(e instanceof Error ? e.message : "수업 리포트를 불러오지 못했어요."));
  }, [student, params.lessonId]);

  if (!student) return null;
  return (
    <main className="mx-auto min-h-screen max-w-[480px] px-5 pb-16">
      <header className="-mx-3 flex items-center pt-2">
        <BackButton fallback="/v2/reports" />
      </header>
      {error ? <p className="mt-4 text-[15px] text-[#B33F00]">{error}</p> : null}
      {!report && !error ? <p className="mt-4 text-[15px] text-[#6E6B62]">수업 리포트를 불러오고 있어요.</p> : null}
      {report ? (
        <article className="pt-4">
          <header className="mb-7 flex flex-col gap-2">
            <p className="m-0 text-[14px] text-[#5C5C5C]">{longDateTime(report.starts_at)} · {report.subject}{report.session_no ? ` · ${report.session_no}회차` : ""}</p>
            <h1 className="m-0 text-[25px] font-bold leading-[1.4] tracking-[-0.035em]">{report.title}</h1>
            {report.topics ? <p className="m-0 whitespace-pre-wrap break-words text-[15px] leading-[1.65] text-[#4A4A4A]">{report.topics}</p> : null}
          </header>
          {report.understanding ? <section className="mb-5 flex items-center justify-between rounded-xl bg-[#F7F5EF] px-4 py-3"><span className="text-[14px] text-[#5C5C5C]">수업 이해도</span><span className="flex" aria-label={`5점 중 ${report.understanding}점`}>{[1,2,3,4,5].map((n) => <HandStar key={n} size={20} filled={n <= report.understanding!} />)}</span></section> : null}
          <Note icon={<HandCircle size={20} />} label="잘한 점" children={report.good} />
          <Note icon={<HandX size={20} />} label="더 연습할 점" children={report.fix} />
          {report.wrong_items.length ? <section className="flex flex-col gap-2 border-t border-[#E6E6E6] py-5"><h2 className="m-0 text-[16px] font-semibold">다시 볼 문항</h2><p className="m-0 text-[15px] leading-[1.7]">{report.wrong_items.join(", ")}</p></section> : null}
          <Note icon={<HandStar size={20} />} label="다음 수업 준비" children={report.next_prep} />
          <ClassBoardsSection studentId={student.id} lessonId={report.lesson_id} />
        </article>
      ) : null}
    </main>
  );
}
