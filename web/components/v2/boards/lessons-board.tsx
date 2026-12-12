"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { v2, type AdminLessonDetail, type AdminLessonRow, type FeedbackInput, type FeedbackState } from "@/lib/v2/api";
import { kst, longDateTime, shortDateTime, ymd } from "@/lib/v2/format";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { CreateAssignmentDialog } from "@/components/v2/create-assignment-dialog";
import { StatusIcon, StatusTag } from "@/components/v2/status-icon";
import { FeedbackNote } from "@/components/v2/feedback-note";
import { PenTextarea } from "@/components/v2/pen-textarea";
import { LessonAiPanel } from "@/components/v2/lesson-ai-panel";
import type { AssignmentPreset } from "@/components/v2/create-assignment-dialog";
import { ClassMaterialsBoard } from "@/components/v2/boards/class-materials-board";
import { CreateLessonDialog, LessonEditor, subjectLine } from "@/components/v2/lesson-editor";
import { ClassStartButton } from "@/components/v2/class-start-button";
import { LessonWrapup } from "@/components/v2/lesson-wrapup";

const COLS = "grid-cols-[96px_minmax(0,2fr)_128px_96px_150px]";

type Group = { key: string; label: string; rows: AdminLessonRow[] };

function isOver(r: AdminLessonRow) {
  return Date.parse(r.ends_at) < Date.now();
}

function LessonStateTag({ row }: { row: AdminLessonRow }) {
  const s: FeedbackState = row.feedback_state;
  if (!isOver(row) && s === "none")
    return (
      <span className="inline-flex items-center gap-[7px] text-[14px] font-medium text-[#4A4A4A]">
        <StatusIcon status="pending" />
        수업 전
      </span>
    );
  if (s === "none")
    return (
      <span className="inline-flex items-center gap-[7px] text-[14px] font-medium text-[#B33F00]">
        <StatusIcon status="late" />
        피드백 안 씀
      </span>
    );
  if (s === "draft")
    return (
      <span className="inline-flex items-center gap-[7px] text-[14px] font-medium">
        <StatusIcon status="review" />
        임시 저장
      </span>
    );
  return (
    <span className="inline-flex items-center gap-[7px] text-[14px] font-medium">
      <StatusIcon status="done" />
      학생에게 보임
    </span>
  );
}


/** Also embedded in the 학생 화면 with lockedStudent: no sidebar, only that student. */
export function LessonsBoard({ lockedStudent = null }: { lockedStudent?: number | null }) {
  const search = useSearchParams();
  const admin = useAdminSession();
  const [rows, setRows] = useState<AdminLessonRow[]>([]);
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [studentFilter, setStudentFilter] = useState<number | null>(lockedStudent ?? (Number(search.get("student")) || null));
  const [selId, setSelId] = useState<number | null>(null);
  const [view, setView] = useState<"wrapup" | "detail">("wrapup");
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await v2.admin.lessonList();
      setRows(data);
      setRefreshKey((k) => k + 1);
      setSelId((cur) => {
        if (cur && data.some((r) => r.id === cur)) return cur;
        const toWrite = data.filter((r) => isOver(r) && r.feedback_state === "none");
        const next = toWrite[toWrite.length - 1] ?? data.find((r) => !isOver(r)) ?? data[data.length - 1];
        return next?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "수업을 불러오지 못했어요.");
    }
  }, []);

  useEffect(() => {
    if (!admin) return;
    load();
    (lockedStudent ? roster.picks(["active", "paused", "left"]).then((r) => r.filter((x) => x.id === lockedStudent)) : roster.picks()).then(setStudents).catch(() => undefined);
  }, [admin, load]);

  const selRow = useMemo(() => rows.find((r) => r.id === selId) ?? null, [rows, selId]);
  const visible = useMemo(() => rows.filter((r) => studentFilter === null || r.student_id === studentFilter), [rows, studentFilter]);

  const groups: Group[] = useMemo(() => {
    const byRecent = (a: AdminLessonRow, b: AdminLessonRow) => Date.parse(b.starts_at) - Date.parse(a.starts_at);
    const bySoon = (a: AdminLessonRow, b: AdminLessonRow) => Date.parse(a.starts_at) - Date.parse(b.starts_at);
    return [
      { key: "write", label: "피드백 쓸 수업", rows: visible.filter((r) => isOver(r) && r.feedback_state === "none").sort(byRecent) },
      { key: "draft", label: "임시 저장", rows: visible.filter((r) => r.feedback_state === "draft").sort(byRecent) },
      { key: "soon", label: "다가오는 수업", rows: visible.filter((r) => !isOver(r) && r.feedback_state === "none").sort(bySoon) },
      { key: "done", label: "지난 수업", rows: visible.filter((r) => r.feedback_state === "published").sort(byRecent) },
    ].filter((g) => g.rows.length);
  }, [visible]);

  const select = (id: number) => {
    if (id === selId) return;
    if (dirty && !window.confirm("저장하지 않은 내용이 있어요. 다른 수업으로 넘어갈까요?")) return;
    setDirty(false);
    setSelId(id);
  };

  const toWriteCount = visible.filter((r) => isOver(r) && r.feedback_state === "none").length;

  if (!admin) return null;

  return (
    <div className={lockedStudent ? "flex min-w-0 flex-wrap" : "flex min-h-screen flex-wrap content-start md:content-stretch"}>
      {lockedStudent ? null : (
        <TeacherSidebar
        active="lessons"
        students={students}
        studentFilter={studentFilter}
        onStudentFilter={setStudentFilter}
        refreshKey={refreshKey}
      />
      )}

      <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
        <div className="min-w-0 flex-[999_1_520px] px-4 pb-10 pt-[26px] md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-[6px]">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">수업 기록</h1>
              <p className="m-0 text-[15px] text-[#4A4A4A]">
                {toWriteCount ? `피드백을 기다리는 수업이 ${toWriteCount}개 있어요.` : "밀린 피드백이 없어요."}
              </p>
            </div>
            <button type="button" onClick={() => setCreating(true)} className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
              수업 추가
            </button>
          </div>
          {error ? <p className="mt-3 text-[15px] text-[#B33F00]">{error}</p> : null}

          <div className="mt-6 overflow-x-auto">
            <div className="min-w-[680px]">
              <div className={`grid ${COLS} gap-4 border-t border-[#E6E6E6] px-3 pb-2 pt-[14px] text-[13px] font-semibold text-[#5C5C5C]`}>
                <span>학생</span>
                <span>수업</span>
                <span>일시</span>
                <span>과제</span>
                <span>피드백</span>
              </div>
              {groups.length === 0 ? (
                <p className="px-3 py-8 text-[15px] text-[#4A4A4A]">등록된 수업이 없어요. 수업 추가로 첫 수업을 넣어 보세요.</p>
              ) : null}
              {groups.map((g) => (
                <div key={g.key} className="mb-[10px]">
                  <h2 className="m-0 flex h-[38px] items-center gap-2 rounded-lg bg-[#F4F4F4] px-3 text-[14px] font-bold">
                    {g.label}
                    <span className="font-medium text-[#5C5C5C]">{g.rows.length}</span>
                  </h2>
                  {g.rows.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => select(r.id)}
                      aria-pressed={selId === r.id}
                      className={`grid w-full ${COLS} min-h-16 items-center gap-4 border-b border-[#EFEFEF] px-3 py-[14px] text-left text-[15px] ${selId === r.id ? "bg-[#FFF9DB]" : "bg-white hover:bg-[#FAFAFA]"}`}
                    >
                      <span className="font-semibold">{r.student_name}</span>
                      <span className="flex min-w-0 flex-col gap-[3px]">
                        <span className="truncate font-medium">{r.title}</span>
                        <span className="text-[13px] text-[#5C5C5C]">{subjectLine(r)}</span>
                      </span>
                      <span className="text-[14px]">{shortDateTime(r.starts_at)}</span>
                      <span className="text-[14px] text-[#4A4A4A]">
                        {r.assignment_count ? `${r.assignment_count}개` : "없음"}
                        {r.open_assignment_count ? <span className="block text-[13px] text-[#5C5C5C]">남은 {r.open_assignment_count}개</span> : null}
                      </span>
                      <span>
                        <LessonStateTag row={r} />
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        <aside aria-label="선택한 수업" className="flex w-full min-w-0 md:w-auto md:min-w-[320px] md:max-w-[520px] flex-[1_1_440px] flex-col gap-5 border-t border-[#E8E8E8] px-4 md:border-l md:border-t-0 md:px-[26px] pb-8 pt-[26px]">
          {selId ? <ClassStartButton key={`c${selId}`} target={{ lessonId: selId }} /> : null}
          {selId ? (
            <div role="tablist" aria-label="쓰는 방식" className="-mb-2 flex gap-1 border-b border-[#E6E6E6]">
              {(
                [
                  ["wrapup", "마무리 (한 번에)"],
                  ["detail", "자세히"],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)} className={`h-10 px-3 text-[15px] ${view === k ? "font-bold shadow-[inset_0_-2px_0_#000]" : "text-[#4A4A4A]"}`}>
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {selId && view === "wrapup" ? (
            <LessonWrapup key={`w${selId}`} lessonId={selId} onDirty={setDirty} onDone={load} />
          ) : selId ? (
            <LessonEditor
              key={selId}
              lessonId={selId}
              students={students}
              onDirty={setDirty}
              onSaved={load}
              onDeleted={() => {
                setSelId(null);
                load();
              }}
            />
          ) : (
            <p className="text-[15px] text-[#4A4A4A]">왼쪽에서 수업을 고르면 여기에서 피드백을 쓸 수 있어요.</p>
          )}
          {selRow ? (
            <div className="border-t border-[#E6E6E6] pt-5">
              <ClassMaterialsBoard key={`m${selRow.id}`} studentId={selRow.student_id} lessonId={selRow.id} compact />
            </div>
          ) : null}
        </aside>
      </main>

      {creating ? (
        <CreateLessonDialog
          students={students}
          defaultStudent={studentFilter}
          onClose={() => setCreating(false)}
          onCreated={(firstId) => {
            setCreating(false);
            setDirty(false);
            setSelId(firstId);
            load();
          }}
        />
      ) : null}
    </div>
  );
}

