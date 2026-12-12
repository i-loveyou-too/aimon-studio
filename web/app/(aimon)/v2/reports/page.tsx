"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { mock, v2, type LessonReportListItem, type MockTrend, type ReportListItem } from "@/lib/v2/api";
import { periodText } from "@/lib/v2/format";
import { useStudentSession } from "@/lib/v2/session";
import { StudentNav } from "@/components/v2/student-nav";
import { TrendChart, TrendFacts } from "@/components/v2/mock-bits";
import { BoardsByDay } from "@/components/v2/class-boards";

const TABS = [["lessons", "수업 리포트"], ["boards", "판서 모아보기"], ["reports", "종합 리포트"], ["trend", "성적 추이"]] as const;
type Tab = (typeof TABS)[number][0];

export default function V2StudentReportsPage() {
  const student = useStudentSession();
  const [items, setItems] = useState<ReportListItem[] | null>(null);
  const [lessonItems, setLessonItems] = useState<LessonReportListItem[] | null>(null);
  const [error, setError] = useState("");
  const [trend, setTrend] = useState<MockTrend | null>(null);
  const [tab, setTabState] = useState<Tab>("lessons");

  // ?tab=boards 처럼 탭을 주소로 열 수 있어요 (예전 자료실 링크, 판서 뷰어의 뒤로가기).
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t && TABS.some(([k]) => k === t)) setTabState(t as Tab);
  }, []);
  const setTab = (t: Tab) => {
    setTabState(t);
    window.history.replaceState(null, "", t === "lessons" ? "/v2/reports" : `/v2/reports?tab=${t}`);
  };

  useEffect(() => {
    if (!student) return;
    v2.reports(student.id)
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "리포트를 불러오지 못했어요."));
    v2.lessonReports(student.id)
      .then(setLessonItems)
      .catch((e) => setError(e instanceof Error ? e.message : "수업 리포트를 불러오지 못했어요."));
    mock.trend(student.id).then(setTrend).catch(() => setTrend(null));
  }, [student]);

  if (!student) return null;
  return (
    <main className="mx-auto min-h-screen max-w-[480px] px-5 pb-28 pt-8">
      <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">성장 기록</h1>
      <p className="mb-0 mt-2 text-[15px] text-[#4A4A4A]">수업에서 쌓인 기록과 성적 흐름을 모아 봐요.</p>
      {error ? <p className="mt-4 text-[15px] text-[#B33F00]">{error}</p> : null}
      <div role="tablist" aria-label="성장 기록 종류" className="mt-6 grid grid-cols-4 border-b border-[#E6E6E6]">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={`min-h-11 whitespace-nowrap px-0 text-[13px] min-[400px]:text-[14px] ${tab === key ? "font-bold text-black shadow-[inset_0_-2px_0_#000]" : "text-[#6E6B62]"}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === "lessons" ? (
        <section role="tabpanel" aria-label="수업 리포트" className="mt-4">
          {lessonItems === null ? <p className="py-4 text-[15px] text-[#6E6B62]">수업 리포트를 불러오고 있어요.</p> : lessonItems.length === 0 ? <p className="py-4 text-[15px] text-[#4A4A4A]">아직 받은 수업 리포트가 없어요. 림쌤이 수업 리포트를 보내면 여기에 쌓여요.</p> : (
            <ul className="m-0 list-none border-t border-[#EFEFEF] p-0">
              {lessonItems.map((r) => (
                <li key={r.lesson_id} className="border-b border-[#EFEFEF]">
                  <Link href={`/v2/lesson-reports/${r.lesson_id}`} className="flex min-h-[68px] items-center justify-between gap-3 py-4">
                    <span className="flex min-w-0 flex-col gap-1">
                      <span className="truncate text-[16px] font-semibold">{r.title}</span>
                      <span className="text-[14px] text-[#4A4A4A]">{new Intl.DateTimeFormat("ko-KR", { dateStyle: "long", timeZone: "Asia/Seoul" }).format(new Date(r.starts_at))} · {r.subject}{r.session_no ? ` · ${r.session_no}회차` : ""}</span>
                    </span>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#6E6E6E" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {tab === "boards" ? (
        <section role="tabpanel" aria-label="판서 모아보기" className="mt-4">
          <BoardsByDay studentId={student.id} />
        </section>
      ) : null}

      {tab === "reports" ? (
        <section role="tabpanel" aria-label="종합 리포트" className="mt-4">
          {items === null ? <p className="py-4 text-[15px] text-[#6E6B62]">종합 리포트를 불러오고 있어요.</p> : items.length === 0 ? <p className="py-4 text-[15px] text-[#4A4A4A]">아직 받은 종합 리포트가 없어요.</p> : (
            <ul className="m-0 list-none border-t border-[#EFEFEF] p-0">
              {items.map((r) => (
                <li key={r.id} className="border-b border-[#EFEFEF]">
                  <Link href={`/v2/reports/${r.id}`} className="flex min-h-[64px] items-center justify-between gap-3 py-4">
                    <span className="flex flex-col gap-1"><span className="text-[16px] font-semibold">{r.title}</span><span className="text-[14px] text-[#4A4A4A]">{periodText(r.period_start, r.period_end)}</span></span>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#6E6E6E" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {tab === "trend" ? (
        <section role="tabpanel" aria-label="성적 추이" className="mt-6 flex flex-col gap-4">
          <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">모의고사 점수 흐름</h2>
          {!trend ? <p className="m-0 text-[15px] text-[#4A4A4A]">성적 추이를 불러오고 있어요.</p> : trend.points.length === 0 ? <p className="m-0 text-[15px] text-[#4A4A4A]">아직 모의고사 성적이 없어요.</p> : <>
            {trend.points.length >= 2 ? <TrendChart points={trend.points} /> : <p className="m-0 text-[15px] text-[#4A4A4A]">{trend.points[0].exam_title} {trend.points[0].score}점. 시험이 두 번 쌓이면 흐름을 그려 줘요.</p>}
            <TrendFacts trend={trend} />
          </>}
        </section>
      ) : null}
      <StudentNav />
    </main>
  );
}
