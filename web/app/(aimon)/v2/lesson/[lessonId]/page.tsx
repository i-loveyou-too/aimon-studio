"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { v2, type Assignment, type LessonDetail } from "@/lib/v2/api";
import { dueText, longDateTime, shortTitle } from "@/lib/v2/format";
import { useStudentSession } from "@/lib/v2/session";
import { FeedbackNote } from "@/components/v2/feedback-note";
import { SubmitBlock, fileInputId } from "@/components/v2/submit-block";
import { ClassBoardsSection } from "@/components/v2/class-boards";
import { BackButton } from "@/components/v2/back-button";

export default function V2LessonPage() {
  const params = useParams<{ lessonId: string }>();
  const student = useStudentSession();
  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!student) return;
    v2.lesson(Number(params.lessonId), student.id)
      .then(setLesson)
      .catch((e) => setError(e instanceof Error ? e.message : "수업을 불러오지 못했어요."));
  }, [student, params.lessonId]);

  useEffect(() => {
    if (lesson && window.location.hash) {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
    }
  }, [lesson]);

  if (!student) return null;
  if (error) {
    return (
      <main className="mx-auto max-w-[480px] px-5 pt-16">
        <p className="text-[16px]">{error}</p>
        <Link href="/v2" className="mt-4 inline-flex h-11 items-center text-[15px] font-semibold underline underline-offset-4">
          홈으로 가기
        </Link>
      </main>
    );
  }
  if (!lesson) return null;

  const replace = (next: Assignment) =>
    setLesson((l) => (l ? { ...l, assignments: l.assignments.map((a) => (a.id === next.id ? next : a)) } : l));
  const todo = lesson.assignments.find((a) => a.status === "pending" || a.status === "late" || a.status === "resubmit");
  const fb = lesson.feedback;
  const subjectLine = [lesson.subject, lesson.session_no ? `${lesson.session_no}회차` : null].filter(Boolean).join(", ");

  return (
    <main className="mx-auto flex min-h-screen max-w-[480px] flex-col">
      <header className="flex items-center px-2 pt-2">
        <BackButton fallback="/v2" />
      </header>

      <section className="flex flex-col gap-2 px-5 pb-[22px] pt-3">
        <p className="m-0 text-[15px] text-[#4A4A4A]">{longDateTime(lesson.starts_at)}</p>
        <h1 className="m-0 text-[26px] font-bold leading-[1.4] tracking-[-0.035em]">{lesson.title}</h1>
      </section>

      <dl className="mx-5 my-0 grid grid-cols-[84px_1fr] border-y border-[#E6E6E6] py-[6px] text-[15px] leading-[1.5]">
        <dt className="py-[10px] text-[#5C5C5C]">과목</dt>
        <dd className="m-0 py-[10px]">{subjectLine}</dd>
        {lesson.topics ? (
          <>
            <dt className="py-[10px] text-[#5C5C5C]">배운 내용</dt>
            <dd className="m-0 whitespace-pre-wrap break-words py-[10px]">{lesson.topics}</dd>
          </>
        ) : null}
        {lesson.materials ? (
          <>
            <dt className="py-[10px] text-[#5C5C5C]">자료</dt>
            <dd className="m-0 py-[10px]">{lesson.materials}</dd>
          </>
        ) : null}
        {lesson.next_lesson ? (
          <>
            <dt className="py-[10px] text-[#5C5C5C]">다음 수업</dt>
            <dd className="m-0 py-[10px]">
              <Link href={`/v2/lesson/${lesson.next_lesson.id}`} className="underline-offset-4 hover:underline">
                {dueText(lesson.next_lesson.starts_at)}
              </Link>
            </dd>
          </>
        ) : null}
      </dl>

      <section className="px-5 pb-2 pt-8">
        <h2 className="m-0 mb-[14px] text-[19px] font-bold tracking-[-0.02em]">과제</h2>
        {lesson.assignments.length ? (
          <div className="flex flex-col gap-8">
            {lesson.assignments.map((a) => (
              <SubmitBlock key={a.id} a={a} studentId={student.id} onChange={replace} />
            ))}
          </div>
        ) : (
          <p className="m-0 text-[15px] text-[#4A4A4A]">이 수업에서 나온 과제는 없어요.</p>
        )}
      </section>

      <section className="px-5 pb-8 pt-9">
        <h2 className="m-0 mb-[14px] text-[19px] font-bold tracking-[-0.02em]">림쌤 피드백</h2>
        {fb ? (
          <FeedbackNote fb={fb} />
        ) : (
          <p className="m-0 text-[15px] text-[#4A4A4A]">수업이 끝나면 림쌤이 여기에 피드백을 남겨요.</p>
        )}
      </section>

      <ClassBoardsSection studentId={student.id} lessonId={lesson.id} compact />

      <div className="flex-1" />

      <div className="sticky bottom-0 border-t border-[#EDEDED] bg-white px-5 pb-[max(28px,env(safe-area-inset-bottom))] pt-3">
        {todo ? (
          <button
            type="button"
            onClick={() => document.getElementById(fileInputId(todo.id))?.click()}
            className="h-14 w-full rounded-[14px] bg-black text-[17px] font-semibold text-white"
          >
            {shortTitle(todo.title)} {todo.status === "resubmit" ? "다시 내기" : "제출하기"}
          </button>
        ) : (
          <Link href="/v2" className="flex h-14 w-full items-center justify-center rounded-[14px] bg-[#F0F0F0] text-[17px] font-semibold">
            홈으로 가기
          </Link>
        )}
      </div>
    </main>
  );
}
