"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CustomStart } from "@/components/v2/mock-import/student-mock-tab";
import Link from "next/link";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { mock, type MockExamRow } from "@/lib/v2/api";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";

const COLS = "grid-cols-[minmax(0,2fr)_150px_110px_110px_90px]";

export default function V2TeacherExamsPage() {
  const admin = useAdminSession();
  const [rows, setRows] = useState<MockExamRow[] | null>(null);
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"all" | "common">("all");
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const router = useRouter();

  useEffect(() => {
    if (!admin) return;
    roster.picks().then(setStudents).catch(() => undefined);
  }, [admin]);

  useEffect(() => {
    if (!admin) return;
    const t = setTimeout(() => {
      mock
        .exams(query.trim() || undefined, scope)
        .then((result) => setRows(result.filter((exam) => !exam.record_only)))
        .catch((e) => setError(e instanceof Error ? e.message : "시험지를 불러오지 못했어요."));
    }, 200);
    return () => clearTimeout(t);
  }, [admin, query, scope]);

  if (!admin) return null;
  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="mock" students={students} studentFilter={null} onStudentFilter={() => undefined} />
      <main className="min-w-0 flex-[999_1_560px] px-4 pb-10 pt-[26px] md:px-8">
        <Link href="/v2/teacher/mock" className="inline-flex h-9 items-center gap-1 text-[15px] text-[#333]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M15 6l-6 6 6 6" />
          </svg>
          모의고사
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-[6px]">
            <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">시험지</h1>
            <p className="m-0 text-[15px] text-[#4A4A4A]">공용 시험지와 학생 전용 시험지를 함께 관리해요.</p>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex h-10 items-center gap-2 rounded-[10px] border border-[#DADADA] px-3">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5C5C5C" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" />
                <path d="M16 16l4 4" />
              </svg>
              <span className="sr-only">시험 이름 검색</span>
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="시험 이름" className="w-[150px] border-0 bg-transparent text-[15px] outline-none" />
            </label>
            <button type="button" onClick={() => setImporting((v) => !v)} className="flex h-10 items-center rounded-[10px] border border-[#CFCFCF] bg-white px-4 text-[15px] font-semibold">
              PDF·텍스트로 가져오기
            </button>
            <Link href="/v2/teacher/mock/exams/new" className="flex h-10 items-center rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
              새 시험지
            </Link>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2" aria-label="시험지 범위">
          {([['all', '전체 시험지'], ['common', '공용 시험지']] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={scope === value}
              onClick={() => setScope(value)}
              className={`h-9 rounded-full px-4 text-[14px] font-semibold ${scope === value ? "bg-black text-white" : "border border-[#DADADA] bg-white text-[#4A4A4A]"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {error ? <p className="mt-3 text-[15px] text-[#B33F00]">{error}</p> : null}
        {importing ? (
          <div className="mt-4 max-w-[760px]">
            <CustomStart studentId={null} onStarted={(id) => router.push(`/v2/teacher/mock/import/${id}`)} />
          </div>
        ) : null}

        <div className="mt-6 overflow-x-auto">
          <div className="min-w-[640px]">
            <div className={`grid ${COLS} gap-4 px-3 pb-2 text-[13px] font-semibold text-[#5C5C5C]`}>
              <span>시험</span>
              <span>종류</span>
              <span>시행일</span>
              <span>문항</span>
              <span>응시</span>
            </div>
            {rows && !rows.length ? (
              <p className="px-3 py-8 text-[15px] text-[#4A4A4A]">{query ? "이 이름의 시험지가 없어요." : "아직 등록한 시험지가 없어요. 새 시험지로 시작해 보세요."}</p>
            ) : null}
            {(rows ?? []).map((e) => (
              <Link
                key={e.id}
                href={`/v2/teacher/mock/exams/${e.id}`}
                className={`grid ${COLS} min-h-[60px] items-center gap-4 border-b border-[#EFEFEF] px-3 py-3 text-[15px] hover:bg-[#FAFAFA]`}
              >
                <span className="flex min-w-0 flex-col gap-[3px]">
                  <span className="truncate font-semibold">{e.title}{e.unverified_count ? <span className="ml-2 text-[12px] font-semibold text-[#B33F00]">정답 확인 필요 {e.unverified_count}</span> : null}</span>
                  <span className="text-[13px] text-[#5C5C5C]">{[e.owner_name ? `개인 · ${e.owner_name}` : "공용", e.elective, e.has_cuts ? "등급컷 있음" : null].filter(Boolean).join(", ")}</span>
                </span>
                <span className="text-[14px]">{e.kind_label}</span>
                <span className="text-[14px]">{e.held_on ? e.held_on.replace(/-/g, ".") : ""}</span>
                <span className="text-[14px]">
                  {e.question_count}문항 {e.scored === false ? "배점 없음" : `${e.total_points}점`}
                </span>
                <span className="text-[14px]">{e.takers}명</span>
              </Link>
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
