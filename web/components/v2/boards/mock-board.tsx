"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { mock, type MockAttemptRow, type MockTrend } from "@/lib/v2/api";
import { shortDateTime } from "@/lib/v2/format";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { CreateAssignmentDialog } from "@/components/v2/create-assignment-dialog";
import { AttemptTag, GROUPS, groupOf } from "@/components/v2/attempt-tag";
import { TrendChart, TrendFacts } from "@/components/v2/mock-bits";

const COLS = "grid-cols-[88px_minmax(0,2fr)_110px_150px_140px]";

/** Also embedded in the 학생 화면 with lockedStudent: no sidebar, only that student. */
export function MockBoard({ lockedStudent = null }: { lockedStudent?: number | null }) {
  const admin = useAdminSession();
  const router = useRouter();
  const search = useSearchParams();
  const [rows, setRows] = useState<MockAttemptRow[] | null>(null);
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [studentFilter, setStudentFilter] = useState<number | null>(lockedStudent ?? (Number(search.get("student")) || null));
  const [trend, setTrend] = useState<MockTrend | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async () => {
    try {
      const data = await mock.attempts();
      setRows(data);
      setRefreshKey((k) => k + 1);
      const fromAssignment = Number(search.get("assignment"));
      if (fromAssignment) {
        const hit = data.find((r) => r.assignment_id === fromAssignment);
        if (hit) router.replace(`/v2/teacher/mock/${hit.id}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "모의고사를 불러오지 못했어요.");
    }
  }, [router, search]);

  useEffect(() => {
    if (!admin) return;
    load();
    (lockedStudent ? roster.picks(["active", "paused", "left"]).then((r) => r.filter((x) => x.id === lockedStudent)) : roster.picks()).then(setStudents).catch(() => undefined);
  }, [admin, load]);

  useEffect(() => {
    setTrend(null);
    if (studentFilter === null) return;
    mock.adminTrend(studentFilter).then(setTrend).catch(() => setTrend(null));
  }, [studentFilter]);

  const visible = useMemo(() => (rows ?? []).filter((r) => studentFilter === null || r.student_id === studentFilter), [rows, studentFilter]);
  const groups = GROUPS.map((g) => ({ ...g, rows: visible.filter((r) => groupOf(r) === g.key) })).filter((g) => g.rows.length);
  const toConfirm = visible.filter((r) => r.status === "submitted").length;
  const selName = students.find((s) => s.id === studentFilter)?.name;

  if (!admin) return null;
  return (
    <div className={lockedStudent ? "flex min-w-0 flex-wrap" : "flex min-h-screen flex-wrap content-start md:content-stretch"}>
      {lockedStudent ? null : (
        <TeacherSidebar active="mock" students={students} studentFilter={studentFilter} onStudentFilter={setStudentFilter} refreshKey={refreshKey} />
      )}

      <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
        <div className="min-w-0 flex-[999_1_540px] px-4 pb-10 pt-[26px] md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-[6px]">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">모의고사</h1>
              <p className="m-0 text-[15px] text-[#4A4A4A]">{toConfirm ? `확정할 성적이 ${toConfirm}개 있어요.` : "확정할 성적이 없어요."}</p>
            </div>
            <div className="flex items-center gap-2">
              <Link href="/v2/teacher/mock/exams" className="flex h-10 items-center rounded-[10px] border border-[#CFCFCF] px-4 text-[15px] font-semibold">
                시험지
              </Link>
              <button type="button" onClick={() => setCreating(true)} className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
                모의고사 내기
              </button>
            </div>
          </div>
          {error ? <p className="mt-3 text-[15px] text-[#B33F00]">{error}</p> : null}

          <div className="mt-6 overflow-x-auto">
            <div className="min-w-[700px]">
              <div className={`grid ${COLS} gap-4 px-3 pb-2 text-[13px] font-semibold text-[#5C5C5C]`}>
                <span>학생</span>
                <span>시험</span>
                <span>점수</span>
                <span>낸 것</span>
                <span>상태</span>
              </div>
              {rows && !groups.length ? (
                <p className="px-3 py-8 text-[15px] text-[#4A4A4A]">아직 낸 모의고사가 없어요. 모의고사 내기로 시험지를 과제로 내 보세요.</p>
              ) : null}
              {groups.map((g) => (
                <div key={g.key} className="mb-[10px]">
                  <h2 className="m-0 flex h-[38px] items-center gap-2 rounded-lg bg-[#F4F4F4] px-3 text-[14px] font-bold">
                    {g.label}
                    <span className="font-medium text-[#5C5C5C]">{g.rows.length}</span>
                  </h2>
                  {g.rows.map((r) => (
                    <Link
                      key={r.id}
                      href={`/v2/teacher/mock/${r.id}`}
                      className={`grid w-full ${COLS} min-h-16 items-center gap-4 border-b border-[#EFEFEF] px-3 py-[14px] text-[15px] hover:bg-[#FAFAFA]`}
                    >
                      <span className="font-semibold">{r.student_name}</span>
                      <span className="flex min-w-0 flex-col gap-[3px]">
                        <span className="truncate font-medium">{r.exam_title}</span>
                        {r.wrong_count !== null ? <span className="text-[13px] text-[#5C5C5C]">틀린 문항 {r.wrong_count}개</span> : null}
                      </span>
                      <span className="flex flex-col gap-[3px]">
                        <span className="font-semibold">{r.score !== null ? `${r.score}점` : "–"}</span>
                        {r.grade ? <span className="text-[13px] text-[#5C5C5C]">{r.grade}등급</span> : null}
                      </span>
                      <span className="flex flex-col gap-[3px] text-[14px]">
                        <span>{r.taken_at ? shortDateTime(r.taken_at) : "안 냄"}</span>
                        {r.summary ? <span className="text-[13px] text-[#5C5C5C]">{r.summary}</span> : null}
                      </span>
                      <AttemptTag r={r} />
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        <aside aria-label="학생 점수 흐름" className="flex w-full min-w-0 md:w-auto md:min-w-[300px] md:max-w-[440px] flex-[1_1_380px] flex-col gap-5 border-t border-[#E8E8E8] px-4 md:border-l md:border-t-0 md:px-[26px] pb-8 pt-[26px]">
          {studentFilter === null ? (
            <p className="m-0 text-[15px] leading-[1.6] text-[#4A4A4A]">왼쪽에서 학생을 고르면 확정한 모의고사로 점수 흐름과 자주 틀리는 단원을 보여 줘요.</p>
          ) : !trend ? (
            <p className="m-0 text-[15px] text-[#4A4A4A]">불러오는 중이에요…</p>
          ) : (
            <>
              <h2 className="m-0 text-[21px] font-bold tracking-[-0.025em]">{selName} 점수 흐름</h2>
              {trend.points.length === 0 ? (
                <p className="m-0 text-[15px] text-[#4A4A4A]">확정한 모의고사가 아직 없어요.</p>
              ) : trend.points.length === 1 ? (
                <p className="m-0 text-[15px]">
                  {trend.points[0].exam_title} {trend.points[0].score}점. 두 번째 시험부터 흐름을 그려요.
                </p>
              ) : (
                <TrendChart points={trend.points} height={190} />
              )}
              {trend.points.length ? (
                <ol className="m-0 flex list-none flex-col p-0 text-[14px]">
                  {[...trend.points].reverse().map((p) => (
                    <li key={p.attempt_id} className="flex items-baseline justify-between gap-3 border-t border-[#EFEFEF] py-2">
                      <span className="min-w-0 truncate">{p.exam_title}</span>
                      <span className="flex-none">
                        <b>{p.score}</b>점{p.grade ? `, ${p.grade}등급` : ""}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
              <TrendFacts trend={trend} />
            </>
          )}
        </aside>
      </main>

      {creating ? (
        <CreateAssignmentDialog
          students={students}
          defaultStudent={studentFilter}
          initialKind="mock"
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            load();
          }}
        />
      ) : null}
    </div>
  );
}
