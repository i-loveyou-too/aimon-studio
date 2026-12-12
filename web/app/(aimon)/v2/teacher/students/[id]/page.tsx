"use client";

import { ReactNode, Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  roster,
  STUDENT_STATUS_LABEL,
  type StudentDetail,
  type StudentOverview,
  type StudentPick,
  type StudentStatus,
} from "@/lib/v2/api";
import { shortDateTime } from "@/lib/v2/format";
import { calendar, type FixedSchedule, type LessonChangeLog } from "@/lib/v2/api";
import { LessonCalendar } from "@/components/v2/calendar/lesson-calendar";
import { AssignmentsBoard } from "@/components/v2/boards/assignments-board";
import { LessonsBoard } from "@/components/v2/boards/lessons-board";
import { ExamDatesBoard } from "@/components/v2/boards/exam-dates-board";
import { ReportsBoard } from "@/components/v2/boards/reports-board";
import { TextbooksBoard } from "@/components/v2/boards/textbooks-board";
import { StudentMockTab } from "@/components/v2/mock-import/student-mock-tab";
import { ClassMaterialsBoard } from "@/components/v2/boards/class-materials-board";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { StudentForm } from "@/components/v2/student-form";
import { StudentStatusTag } from "@/components/v2/student-status-tag";
import { StatusTag } from "@/components/v2/status-icon";
import { ClassStartButton } from "@/components/v2/class-start-button";
import { AttemptTag } from "@/components/v2/attempt-tag";

const TABS = [
  ["home", "홈"],
  ["calendar", "캘린더"],
  ["lessons", "수업·리포트"],
  ["materials", "수업 자료"],
  ["assignments", "과제"],
  ["mock", "모의고사"],
  ["fixpatch", "FIX/PATCH"],
  ["textbooks", "교재"],
  ["exams", "시험 일정"],
  ["reports", "기간 리포트"],
  ["info", "기본 정보"],
] as const;
type TabKey = (typeof TABS)[number][0];
const isTab = (v: string | null): v is TabKey => TABS.some(([k]) => k === v);

/** What each status change means, shown before it is applied. */
const MOVES: Record<StudentStatus, { to: StudentStatus; label: string; explain: string }[]> = {
  active: [
    { to: "paused", label: "휴원 처리", explain: "목록에 휴원으로 표시돼요. 학생은 지금처럼 로그인할 수 있어요." },
    { to: "left", label: "퇴원 처리", explain: "학생 로그인이 막히고 지금 로그인된 기기도 로그아웃돼요. 수업·과제·모의고사·리포트 기록은 그대로 남아요." },
  ],
  paused: [
    { to: "active", label: "재원으로 돌리기", explain: "다시 재원 학생으로 표시돼요." },
    { to: "left", label: "퇴원 처리", explain: "학생 로그인이 막히고 지금 로그인된 기기도 로그아웃돼요. 수업·과제·모의고사·리포트 기록은 그대로 남아요." },
  ],
  left: [{ to: "active", label: "재등록", explain: "같은 계정과 같은 전화번호로 다시 로그인할 수 있어요. 예전 기록도 그대로 이어져요." }],
};

export default function V2TeacherStudentPage() {
  return (
    <Suspense fallback={null}>
      <StudentPage />
    </Suspense>
  );
}

function StudentPage() {
  const admin = useAdminSession();
  const params = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const id = Number(params.id);
  const tabParam = search.get("tab");
  const tab: TabKey = isTab(tabParam) ? tabParam : "home";
  const setTab = (t: TabKey) => router.replace(`/v2/teacher/students/${id}?tab=${t}`, { scroll: false });
  const [students, setStudents] = useState<StudentPick[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [s, setS] = useState<StudentDetail | null>(null);
  const [ov, setOv] = useState<StudentOverview | null>(null);
  const [ovFailed, setOvFailed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(search.get("new") ? "등록했어요. 학생은 이 전화번호로 바로 로그인할 수 있어요." : "");
  const [editing, setEditing] = useState(false);
  const [move, setMove] = useState<StudentStatus | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    roster
      .get(id)
      .then(setS)
      .catch((e) => setError(e instanceof Error ? e.message : "학생을 불러오지 못했어요."));
    roster
      .overview(id)
      .then((d) => {
        setOv(d);
        setOvFailed(false);
      })
      .catch(() => setOvFailed(true));
  }, [id]);

  useEffect(() => {
    if (admin && id) load();
  }, [admin, id, load]);

  useEffect(() => {
    if (admin) roster.picks().then(setStudents).catch(() => undefined);
  }, [admin]);

  if (!admin) return null;

  const shell = (body: ReactNode) => (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="students" students={students} studentFilter={id} studentTab={tab} refreshKey={refreshKey} />
      <main className="min-w-0 flex-[999_1_560px] px-4 pb-12 pt-5 md:px-8 md:pt-[26px]">
        <Link href="/v2/teacher/students" className="text-[14px] text-[#4A4A4A] underline underline-offset-4">
          학생 목록
        </Link>
        {body}
      </main>
    </div>
  );

  if (!s) return shell(<p className="mt-6 text-[15px] text-[#4A4A4A]">{error || "불러오는 중…"}</p>);

  const applyMove = async () => {
    if (!move) return;
    setBusy(true);
    setError("");
    try {
      const next = await roster.setStatus(s.id, move, note.trim() || undefined);
      setS(next);
      setNotice(
        move === "left"
          ? "퇴원 처리했어요. 학생 로그인이 막혔고 기록은 그대로 남아 있어요."
          : s.status === "left"
            ? "재등록했어요. 같은 번호로 다시 로그인할 수 있어요."
            : `${STUDENT_STATUS_LABEL[move]}으로 바꿨어요.`,
      );
      setMove(null);
      setNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "상태를 바꾸지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const chosen = move ? MOVES[s.status].find((m) => m.to === move) : null;

  return shell(
    <>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-[6px]">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">{s.name}</h1>
            <span className="text-[17px] text-[#4A4A4A]">{s.grade}</span>
            <StudentStatusTag status={s.status} />
          </div>
          <p className="m-0 text-[15px] text-[#4A4A4A]">
            {[s.school, s.started_on ? `${s.started_on} 시작` : null].filter(Boolean).join(", ") || "학교와 시작일은 아직 비어 있어요."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {s.status !== "left" ? (
            <ClassStartButton
              target={{ studentId: s.id }}
              label="오늘 수업 시작"
              sub={null}
              className="flex h-10 items-center gap-2 rounded-[10px] bg-[#1F4FD1] px-4 text-[15px] font-semibold text-white disabled:opacity-50"
            />
          ) : null}
          <button type="button" onClick={() => setEditing(true)} className="h-10 rounded-[10px] border border-[#DADADA] bg-white px-4 text-[15px]">
            정보 고치기
          </button>
          {MOVES[s.status].map((m) => (
            <button
              key={m.to}
              type="button"
              aria-pressed={move === m.to}
              onClick={() => setMove(move === m.to ? null : m.to)}
              className={`h-10 rounded-[10px] px-4 text-[15px] ${move === m.to ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <p className="m-0 mt-3 text-[15px] empty:hidden" aria-live="polite">
        {error ? <span className="text-[#B33F00]">{error}</span> : notice ? <span className="text-[#1E8E4E]">{notice}</span> : null}
      </p>

      {chosen ? (
        <div className="mt-2 flex max-w-[720px] flex-col gap-3 rounded-2xl border border-[#E0E0E0] p-5">
          <p className="m-0 text-[15px]">
            <b>{chosen.label}</b>: {chosen.explain}
          </p>
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">메모 (선택)</span>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={chosen.to === "left" ? "예: 2학기 끝나고 그만둠" : ""}
              className="h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black"
            />
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setMove(null)} className="h-10 rounded-[10px] border border-[#DADADA] bg-white px-4 text-[15px]">
              취소
            </button>
            <button type="button" disabled={busy} onClick={applyMove} className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white disabled:opacity-50">
              {busy ? "바꾸는 중…" : chosen.label}
            </button>
          </div>
        </div>
      ) : null}

      {editing ? (
        <div className="mt-2 max-w-[720px]">
          <StudentForm
            initial={s}
            onCancel={() => setEditing(false)}
            onSaved={(next) => {
              setS(next);
              setEditing(false);
              setNotice("고친 내용을 저장했어요.");
            }}
          />
        </div>
      ) : null}

      <nav aria-label="학생 메뉴" className="z-10 md:sticky md:top-0 -mx-4 mt-3 flex gap-1 overflow-x-auto border-b border-[#E6E6E6] bg-white px-4 md:-mx-8 md:px-8">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-current={tab === k ? "page" : undefined}
            onClick={() => setTab(k)}
            className={`h-11 flex-none whitespace-nowrap px-3 text-[15px] ${tab === k ? "font-bold shadow-[inset_0_-2px_0_#000]" : "text-[#4A4A4A]"}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "calendar" ? (
        <div className="mt-4 flex flex-col gap-6">
          <LessonCalendar studentId={s.id} students={[{ id: s.id, name: s.name, grade: s.grade, status: s.status }]} onChanged={() => setRefreshKey((k) => k + 1)} />
          <ScheduleHistory studentId={s.id} refreshKey={refreshKey} />
        </div>
      ) : null}
      {tab === "lessons" ? (
        <div className="-mx-4 md:-mx-8">
          <LessonsBoard lockedStudent={s.id} />
        </div>
      ) : null}
      {tab === "materials" ? <ClassMaterialsBoard studentId={s.id} /> : null}
      {tab === "assignments" ? (
        <div className="-mx-4 md:-mx-8">
          <AssignmentsBoard lockedStudent={s.id} />
        </div>
      ) : null}
      {tab === "fixpatch" ? (
        <div className="-mx-4 md:-mx-8">
          <AssignmentsBoard lockedStudent={s.id} seriesOnly />
        </div>
      ) : null}
      {tab === "mock" ? (
        <div className="mt-4">
          <StudentMockTab studentId={s.id} students={[{ id: s.id, name: s.name, grade: s.grade, status: s.status }]} initialImport={Number(search.get("import")) || null} />
        </div>
      ) : null}
      {tab === "textbooks" ? (
        <div className="-mx-4 md:-mx-8">
          <TextbooksBoard lockedStudent={s.id} />
        </div>
      ) : null}
      {tab === "exams" ? (
        <div className="-mx-4 md:-mx-8">
          <ExamDatesBoard lockedStudent={s.id} />
        </div>
      ) : null}
      {tab === "reports" ? (
        <div className="-mx-4 md:-mx-8">
          <ReportsBoard lockedStudent={s.id} />
        </div>
      ) : null}

      {tab === "home" || tab === "info" ? (
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Section title="기본 정보">
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[15px]">
            <dt className="text-[#5C5C5C]">학생 전화번호</dt>
            <dd className="m-0 tabular-nums">
              {s.phone_display}
              <span className="block text-[13px] text-[#5C5C5C]">학생 로그인 아이디</span>
            </dd>
            <dt className="text-[#5C5C5C]">학부모 전화번호</dt>
            <dd className="m-0 tabular-nums">{s.parent_phone_display || "—"}</dd>
            <dt className="text-[#5C5C5C]">학교</dt>
            <dd className="m-0">{s.school || "—"}</dd>
            <dt className="text-[#5C5C5C]">학년</dt>
            <dd className="m-0">{s.grade}</dd>
            <dt className="text-[#5C5C5C]">수업 시작일</dt>
            <dd className="m-0 tabular-nums">{s.started_on || "—"}</dd>
          </dl>
          {s.memo ? <p className="m-0 mt-4 whitespace-pre-wrap rounded-xl bg-[#F7F7F7] px-4 py-3 text-[15px]">{s.memo}</p> : null}
        </Section>

        {tab === "home" ? (
          <>
        <Section title="수업 기록" open={() => setTab("calendar")}>
          {ov ? (
            <div className="flex flex-col gap-2 text-[15px]">
              <p className="m-0">
                지금까지 <b>{ov.lessons_total}</b>번
                {ov.feedback_missing ? (
                  <>
                    , 피드백 안 쓴 수업 <b className="text-[#B33F00]">{ov.feedback_missing}</b>개
                  </>
                ) : null}
              </p>
              {ov.last_lesson ? <Line label="지난 수업" text={`${shortDateTime(ov.last_lesson.starts_at)} ${ov.last_lesson.title}`} /> : null}
              {ov.next_lesson ? <Line label="다음 수업" text={`${shortDateTime(ov.next_lesson.starts_at)} ${ov.next_lesson.title}`} /> : null}
            </div>
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

        <Section title="과제 현황" open={() => setTab("assignments")}>
          {ov ? (
            <div className="flex flex-col gap-3">
              <p className="m-0 text-[15px]">
                진행 중 <b>{ov.assignments.pending + ov.assignments.late + ov.assignments.resubmit}</b>, 확인할 것 <b>{ov.assignments.review}</b>, 끝난 것{" "}
                <b>{ov.assignments.done}</b>
              </p>
              {ov.open_assignments.length ? (
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {ov.open_assignments.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 text-[15px]">
                      <span className="truncate">{a.title}</span>
                      <StatusTag status={a.status} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

        <Section title="모의고사" open={() => setTab("mock")}>
          {ov ? (
            ov.mocks.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {ov.mocks.map((m) => (
                  <li key={m.id}>
                    <Link href={`/v2/teacher/mock/${m.id}`} className="flex items-center justify-between gap-3 text-[15px] hover:underline">
                      <span className="truncate">
                        {m.exam_title}
                        {m.score !== null ? <span className="text-[#4A4A4A]"> {m.score}/{m.total}점</span> : null}
                      </span>
                      <AttemptTag r={m} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[15px] text-[#4A4A4A]">아직 본 모의고사가 없어요.</p>
            )
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

        <Section title="시험 일정" open={() => setTab("exams")}>
          {ov ? (
            ov.exams.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {ov.exams.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-3 text-[15px]">
                    <span className="truncate">
                      {e.title} <span className="text-[#4A4A4A]">{e.date}</span>
                    </span>
                    <b className="flex-none tabular-nums">{e.phase === "during" ? "시험 중" : e.days_left === 0 ? "D-DAY" : `D-${e.days_left}`}</b>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[15px] text-[#4A4A4A]">다가오는 시험이 없어요.</p>
            )
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

        <Section title="FIX / PATCH" open={() => setTab("fixpatch")}>
          {ov ? (
            ov.fixpatch.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {ov.fixpatch.map((f) => (
                  <li key={f.assignment_id} className="flex items-center justify-between gap-3 text-[15px]">
                    <span className="truncate">{f.title}</span>
                    <StatusTag status={f.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[15px] text-[#4A4A4A]">낸 FIX·PATCH가 없어요.</p>
            )
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

        <Section title="교재" open={() => setTab("textbooks")}>
          {ov ? (
            ov.textbooks.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {ov.textbooks.map((b, i) => (
                  <li key={`${b.title}-${i}`} className="flex items-center justify-between gap-3 text-[15px]">
                    <span className="truncate">
                      <span className="mr-2 text-[13px] font-semibold text-[#5C5C5C]">{b.role === "main" ? "주교재" : "부교재"}</span>
                      {b.title}
                    </span>
                    <span className="flex-none text-[14px] text-[#4A4A4A]">
                      숙제 {b.homework_count}번{b.next_page ? `, 다음 ${b.next_page}쪽` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[15px] text-[#4A4A4A]">연결된 교재가 없어요.</p>
            )
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

        <Section title="학부모 리포트" open={() => setTab("reports")}>
          {ov ? (
            <div className="flex flex-col gap-2 text-[15px]">
              <p className="m-0">
                리포트 <b>{ov.reports_total}</b>개 가운데 <b>{ov.reports_published}</b>개 공개
              </p>
              {ov.last_report ? <Line label="최근" text={`${ov.last_report.title}${ov.last_report.is_published ? "" : " (아직 비공개)"}`} /> : null}
              <Line label="학부모 링크" text={ov.parent_link ? "만들어져 있어요" : "아직 없어요"} />
            </div>
          ) : (
            <Empty failed={ovFailed} />
          )}
        </Section>

          </>
        ) : null}

        <Section title="상태 기록">
          {s.status_logs.length ? (
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
              {s.status_logs.map((l, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-3 text-[15px]">
                  <span className="tabular-nums text-[#5C5C5C]">{shortDateTime(l.created_at)}</span>
                  <span>
                    {l.from_status ? `${STUDENT_STATUS_LABEL[l.from_status]}에서 ` : ""}
                    <b>{STUDENT_STATUS_LABEL[l.to_status]}</b>
                    {l.note ? <span className="text-[#4A4A4A]">, {l.note}</span> : null}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="m-0 text-[15px] text-[#4A4A4A]">상태를 바꾼 적이 없어요. 처음부터 재원 학생이에요.</p>
          )}
        </Section>
      </div>
      ) : null}
    </>,
  );
}

/** 고정 수업(현재·지난)과 취소·휴강·변경 기록. */
function ScheduleHistory({ studentId, refreshKey }: { studentId: number; refreshKey: number }) {
  const [rules, setRules] = useState<FixedSchedule[] | null>(null);
  const [log, setLog] = useState<LessonChangeLog[]>([]);
  useEffect(() => {
    calendar.schedules(studentId).then(setRules).catch(() => setRules([]));
    calendar.history(studentId).then(setLog).catch(() => setLog([]));
  }, [studentId, refreshKey]);
  const ACT: Record<string, string> = { create: "등록", move: "변경", cancel: "취소", holiday: "휴강", makeup: "보강", restore: "되돌림", split: "반복 변경", end: "반복 종료" };
  const fmt = (v: Record<string, unknown> | null) =>
    v ? [v.weekday ? `${v.weekday}요일` : null, v.date ?? null, v.start && v.end ? `${v.start}–${v.end}` : null].filter(Boolean).join(" ") : "";
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="flex flex-col gap-3 rounded-2xl border border-[#E0E0E0] p-5" aria-label="고정 수업">
        <h2 className="m-0 text-[17px] font-bold">고정 수업</h2>
        {rules === null ? (
          <p className="m-0 text-[15px] text-[#6E6E6E]">불러오는 중…</p>
        ) : rules.length ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[15px]">
            {rules.map((r) => (
              <li key={r.id} className={`flex flex-wrap items-baseline justify-between gap-2 ${r.current ? "" : "text-[#8A8A8A]"}`}>
                <span>
                  매주 <b>{r.weekday_label}</b> {r.start_time}–{r.end_time} {r.title ?? ""}
                </span>
                <span className="text-[13px]">
                  {r.effective_start_date}부터{r.effective_end_date ? ` ${r.effective_end_date}까지` : ""}
                  {r.is_active ? "" : " (중단)"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-[15px] text-[#4A4A4A]">고정 수업이 없어요. 캘린더에서 빈 시간을 눌러 등록해요.</p>
        )}
      </section>
      <section className="flex flex-col gap-3 rounded-2xl border border-[#E0E0E0] p-5" aria-label="일정 변경 기록">
        <h2 className="m-0 text-[17px] font-bold">일정 변경 기록</h2>
        {log.length ? (
          <ol className="m-0 flex max-h-[320px] list-none flex-col gap-2 overflow-y-auto p-0 text-[14px]">
            {log.map((l) => (
              <li key={l.id} className="flex flex-wrap gap-x-2">
                <span className="tabular-nums text-[#5C5C5C]">{shortDateTime(l.created_at)}</span>
                <b>
                  {ACT[l.action] ?? l.action}
                  {l.scope === "following" ? " (이후 전체)" : ""}
                </b>
                <span>
                  {fmt(l.before)}
                  {l.before && l.after ? " → " : ""}
                  {fmt(l.after)}
                </span>
                {l.reason ? <span className="text-[#4A4A4A]">{l.reason}</span> : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="m-0 text-[15px] text-[#4A4A4A]">아직 바뀐 일정이 없어요.</p>
        )}
      </section>
    </div>
  );
}

function Section({ title, open, children }: { title: string; open?: () => void; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-2xl border border-[#E0E0E0] p-5" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-[17px] font-bold">{title}</h2>
        {open ? (
          <button type="button" onClick={open} className="h-9 flex-none text-[14px] text-[#333] underline underline-offset-4">
            열기
          </button>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Line({ label, text }: { label: string; text: string }) {
  return (
    <p className="m-0 flex gap-3">
      <span className="w-[84px] flex-none text-[#5C5C5C]">{label}</span>
      <span className="min-w-0 truncate">{text}</span>
    </p>
  );
}

function Empty({ failed }: { failed: boolean }) {
  return <p className="m-0 text-[15px] text-[#6E6E6E]">{failed ? "불러오지 못했어요. 새로고침해 보세요." : "불러오는 중…"}</p>;
}
