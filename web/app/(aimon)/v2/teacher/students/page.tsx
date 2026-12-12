"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { roster, type StudentList, type StudentPick, type StudentStatus } from "@/lib/v2/api";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { StudentForm } from "@/components/v2/student-form";
import { StudentStatusTag } from "@/components/v2/student-status-tag";

type View = "current" | StudentStatus | "all";
const VIEWS: { key: View; label: string; status: StudentStatus[] }[] = [
  { key: "current", label: "다니는 학생", status: ["active", "paused"] },
  { key: "active", label: "재원", status: ["active"] },
  { key: "paused", label: "휴원", status: ["paused"] },
  { key: "left", label: "퇴원", status: ["left"] },
  { key: "all", label: "전체", status: [] },
];

export default function V2TeacherStudentsPage() {
  const admin = useAdminSession();
  const router = useRouter();
  const [data, setData] = useState<StudentList | null>(null);
  const [view, setView] = useState<View>("current");
  const [grade, setGrade] = useState("");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    const status = VIEWS.find((v) => v.key === view)?.status ?? [];
    roster
      .list({ q: query, status, grade: grade || undefined })
      .then((d) => {
        setData(d);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "학생 목록을 불러오지 못했어요."));
  }, [view, grade, query]);

  useEffect(() => {
    if (!admin) return;
    const t = setTimeout(load, query ? 200 : 0);
    return () => clearTimeout(t);
  }, [admin, load, query]);

  if (!admin) return null;

  const picks: StudentPick[] = [];
  const counts = data?.counts;
  const seg = (on: boolean) =>
    `flex h-10 flex-none items-center gap-[6px] rounded-[10px] px-3 text-[14px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white text-[#333]"}`;
  const countOf = (k: View) =>
    !counts ? null : k === "current" ? counts.active + counts.paused : k === "all" ? counts.total : counts[k];

  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="students" students={picks} studentFilter={null} onStudentFilter={() => undefined} />
      <main className="min-w-0 flex-[999_1_560px] px-4 pb-12 pt-5 md:px-8 md:pt-[26px]">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-[6px]">
            <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">학생</h1>
            {counts ? (
              <p className="m-0 text-[15px] text-[#4A4A4A]">
                모두 <b className="text-black">{counts.total}</b>명 가운데 재원 <b className="text-black">{counts.active}</b>명, 휴원{" "}
                <b className="text-black">{counts.paused}</b>명이에요.
              </p>
            ) : (
              <p className="m-0 text-[15px] text-[#4A4A4A]">불러오는 중…</p>
            )}
          </div>
          {!adding ? (
            <button type="button" onClick={() => setAdding(true)} className="h-11 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
              학생 등록
            </button>
          ) : null}
        </div>

        {adding ? (
          <div className="mt-5 max-w-[720px]">
            <StudentForm onCancel={() => setAdding(false)} onSaved={(s) => router.push(`/v2/teacher/students/${s.id}?new=1`)} />
          </div>
        ) : null}

        <div className="mt-6 flex flex-col gap-3">
          <div className="-mx-4 flex gap-[6px] overflow-x-auto px-4 md:mx-0 md:flex-wrap md:px-0" role="group" aria-label="상태">
            {VIEWS.map((v) => (
              <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => setView(v.key)} className={seg(view === v.key)}>
                {v.label}
                {countOf(v.key) !== null ? <span className={view === v.key ? "text-white/70" : "text-[#6E6E6E]"}>{countOf(v.key)}</span> : null}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="이름, 전화번호, 학교로 찾기"
              aria-label="학생 찾기"
              className="h-11 min-w-0 flex-[1_1_180px] rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black"
            />
            <select
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              aria-label="학년"
              className="h-11 flex-[0_0_120px] rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px]"
            >
              <option value="">모든 학년</option>
              {(data?.grades ?? []).map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error ? (
          <p className="mt-4 text-[15px] text-[#B33F00]" role="alert">
            {error}
          </p>
        ) : null}

        {data ? (
          data.students.length ? (
            <ul className="m-0 mt-4 list-none divide-y divide-[#EDEDED] rounded-2xl border border-[#E0E0E0] p-0">
              <li className="hidden grid-cols-[minmax(110px,1.2fr)_70px_minmax(120px,1.4fr)_minmax(130px,1fr)_96px_64px] gap-3 px-4 py-2 text-[13px] font-semibold text-[#5C5C5C] md:grid">
                <span>이름</span>
                <span>학년</span>
                <span>학교</span>
                <span>전화번호</span>
                <span>시작일</span>
                <span>상태</span>
              </li>
              {data.students.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/v2/teacher/students/${s.id}`}
                    className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-[#FAFAFA] focus-visible:bg-[#FAFAFA] md:grid-cols-[minmax(110px,1.2fr)_70px_minmax(120px,1.4fr)_minmax(130px,1fr)_96px_64px] md:gap-y-0"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-[16px] font-semibold">
                      <span className="truncate">{s.name}</span>
                      <span className="text-[14px] font-normal text-[#5C5C5C] md:hidden">{s.grade}</span>
                    </span>
                    <span className="hidden text-[15px] md:block">{s.grade}</span>
                    <span className="col-span-2 row-start-2 truncate text-[14px] text-[#5C5C5C] md:hidden">
                      {s.school ? `${s.school}, ` : ""}
                      {s.phone_display}
                    </span>
                    <span className="hidden truncate text-[15px] md:block">{s.school || "—"}</span>
                    <span className="hidden text-[15px] tabular-nums md:block">{s.phone_display}</span>
                    <span className="hidden text-[14px] tabular-nums text-[#5C5C5C] md:block">{s.started_on ?? "—"}</span>
                    <span className="col-start-2 row-start-1 md:col-start-auto md:row-start-auto">
                      <StudentStatusTag status={s.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-4 rounded-2xl border border-dashed border-[#D0D0D0] px-5 py-10 text-center text-[15px] text-[#4A4A4A]">
              {query || grade || view !== "current" ? "조건에 맞는 학생이 없어요. 검색어나 필터를 바꿔 보세요." : "아직 학생이 없어요. 학생 등록으로 첫 학생을 넣어 주세요."}
            </div>
          )
        ) : null}
      </main>
    </div>
  );
}
