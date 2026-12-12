"use client";

import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { calendar, materials, v2, type AdminLessonDetail, type CalItem, type StudentPick } from "@/lib/v2/api";
import { fileSize, shortDateTime } from "@/lib/v2/format";
import { CreateAssignmentDialog, type Kind } from "@/components/v2/create-assignment-dialog";
import { LessonEditor } from "@/components/v2/lesson-editor";
import { LessonWrapup } from "@/components/v2/lesson-wrapup";
import { ClassStartButton } from "@/components/v2/class-start-button";
import { ClassMaterialsBoard } from "@/components/v2/boards/class-materials-board";
import { StatusTag } from "@/components/v2/status-icon";
import { dayLabel, live, withOverlapCheck } from "@/components/v2/calendar/cal-utils";

export type PanelTab = "summary" | "wrapup" | "report" | "homework" | "schedule";
type Tab = PanelTab;
export type PanelStart = { tab: PanelTab; assign?: Kind | null };

/**
 * Everything about one lesson, opened from the calendar: 리포트 (the existing feedback editor),
 * 숙제·FIX/PATCH·PDF, 일정 변경 (이번만 / 이후 전체), 휴강·취소, 보강, 완료.
 * Desktop: a side panel. Phone: a full-screen sheet.
 */
export function LessonPanel({
  item,
  students,
  inStudentScreen,
  start,
  onStart,
  onClose,
  onChanged,
  onMakeup,
}: {
  item: CalItem;
  /** Where to open (kept by the calendar when the item gets a new key after the first open). */
  start?: PanelStart | null;
  onStart: (s: PanelStart) => void;
  students: StudentPick[];
  inStudentScreen: boolean;
  onClose: () => void;
  onChanged: (nextKey?: string | null) => void;
  onMakeup: (item: CalItem) => void;
}) {
  const [tab, setTab] = useState<Tab>(start?.tab ?? "summary");
  const [lessonId, setLessonId] = useState<number | null>(item.lesson_id ?? null);
  const [detail, setDetail] = useState<AdminLessonDetail | null>(null);
  const [assignKind, setAssignKind] = useState<Kind | null>(start?.assign ?? null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const closeRef = useRef<() => void>(() => {});
  const nestedAssignmentRef = useRef(assignKind !== null);
  nestedAssignmentRef.current = assignKind !== null;

  const isLesson = item.kind === "lesson";
  const alive = live(item);

  const loadDetail = useCallback(async (id: number) => {
    try {
      setDetail(await v2.admin.lessonDetail(id));
    } catch {
      setDetail(null);
    }
  }, []);

  useEffect(() => {
    if (lessonId) loadDetail(lessonId);
  }, [lessonId, loadDetail]);

  const close = () => {
    if (dirty && !window.confirm("저장하지 않은 리포트가 있어요. 닫을까요?")) return;
    onClose();
  };
  closeRef.current = close;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !nestedAssignmentRef.current && !document.querySelector(".v2-dialog-backdrop")) closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** 리포트·숙제는 2.0 수업 기록에 붙어요. 처음 열 때 만들어요. */
  const ensureLesson = async (then: PanelStart): Promise<number | null> => {
    if (lessonId) return lessonId;
    setBusy(true);
    setError("");
    try {
      const r = await calendar.open(item.key);
      setLessonId(r.lesson_id);
      if (r.item_key !== item.key) {
        // The calendar reloads and reopens this lesson under its new key, at the same place.
        onStart(then);
        onChanged(r.item_key);
        return null;
      }
      onChanged(item.key);
      return r.lesson_id;
    } catch (e) {
      setError(e instanceof Error ? e.message : "수업 기록을 열지 못했어요.");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const go = async (t: Tab) => {
    if ((t === "report" || t === "homework" || t === "wrapup") && !(await ensureLesson({ tab: t }))) return;
    setTab(t);
  };

  const run = async (fn: () => Promise<{ item_key: string } | null>, done: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await fn();
      if (!r) return;
      setNotice(done);
      onChanged(r.item_key);
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const tabs: [Tab, string][] = isLesson
    ? [
        ["summary", "요약"],
        ["wrapup", "마무리"],
        ["report", "리포트 자세히"],
        ["homework", "숙제·자료"],
        ["schedule", "일정"],
      ]
    : [["summary", "요약"]];

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={close}>
      <aside
        onClick={(e) => e.stopPropagation()}
        aria-label="수업 상세"
        className={`flex h-full w-full flex-col overflow-hidden bg-white shadow-xl ${tab === "wrapup" ? "md:max-w-[760px]" : "md:max-w-[520px]"}`}
      >
        <header className="flex flex-col gap-2 border-b border-[#EAEAEA] px-5 pb-3 pt-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-[14px] text-[#4A4A4A]">
                {inStudentScreen ? null : (
                  <>
                    <Link href={`/v2/teacher/students/${item.student_id}?tab=calendar`} className="font-semibold text-black underline underline-offset-4">
                      {item.student_name}
                    </Link>{" "}
                  </>
                )}
                {dayLabel(item.date)} {item.start ? `${item.start}${item.end ? `–${item.end}` : ""}` : ""}
              </span>
              <h2 className="m-0 truncate text-[20px] font-bold tracking-[-0.02em]">
                {item.kind === "due" ? `${item.series ? `${item.series} ` : ""}${item.title}` : item.kind === "exam" ? `시험: ${item.title}` : item.title}
              </h2>
              {isLesson ? (
                <span className="flex flex-wrap items-center gap-2 text-[13px]">
                  <Tag>{item.fixed ? "고정" : "변동"}</Tag>
                  {item.type_label && item.type_label !== "정규" ? <Tag>{item.type_label}</Tag> : null}
                  <Tag tone={alive ? (item.status === "completed" ? "gray" : "ok") : "off"}>{item.status_label}</Tag>
                  {item.conflict && alive ? <Tag tone="warn">시간 겹침</Tag> : null}
                  {item.location ? <span className="text-[#5C5C5C]">{item.location}</span> : null}
                </span>
              ) : null}
            </div>
            <button type="button" onClick={close} aria-label="닫기" className="flex h-10 w-10 flex-none items-center justify-center rounded-full text-[22px] hover:bg-[#F2F2F2]">
              ×
            </button>
          </div>
          {tabs.length > 1 ? (
            <div role="tablist" className="-mx-5 flex gap-1 overflow-x-auto px-5">
              {tabs.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  disabled={!alive && (k === "report" || k === "homework" || k === "wrapup") && !lessonId}
                  onClick={() => go(k)}
                  className={`h-10 flex-none px-3 text-[15px] disabled:opacity-40 ${tab === k ? "font-bold shadow-[inset_0_-2px_0_#000]" : "text-[#4A4A4A]"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
        </header>

        <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 pb-10 pt-4">
          {error ? (
            <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
              {error}
            </p>
          ) : notice ? (
            <p className="m-0 text-[15px] text-[#1E8E4E]" aria-live="polite">
              {notice}
            </p>
          ) : null}

          {item.kind === "due" ? <DueSummary item={item} inStudentScreen={inStudentScreen} /> : null}
          {item.kind === "exam" ? (
            <p className="m-0 text-[15px]">
              {dayLabel(item.date)} 시험이에요. 시험 일정은{" "}
              <Link href={inStudentScreen ? `?tab=exams` : `/v2/teacher/students/${item.student_id}?tab=exams`} className="underline underline-offset-4">
                시험 일정
              </Link>
              에서 고칠 수 있어요.
            </p>
          ) : null}

          {isLesson && tab === "summary" ? (
            <div className="flex flex-col gap-4">
              {item.memo ? <p className="m-0 rounded-xl bg-[#F6F6F6] px-4 py-3 text-[15px]">{item.memo}</p> : null}
              <dl className="m-0 grid grid-cols-[96px_1fr] gap-y-2 text-[15px]">
                <dt className="text-[#5C5C5C]">리포트</dt>
                <dd className="m-0">{item.report === "published" ? "학생·학부모에게 보냈어요" : item.report === "draft" ? "임시 저장" : "아직 안 씀"}</dd>
                <dt className="text-[#5C5C5C]">숙제</dt>
                <dd className="m-0">{item.homework ? `${item.homework}개` : "없음"}</dd>
              </dl>
              {alive ? <ClassStartButton target={{ lessonId, calendarKey: item.key }} disabled={busy} /> : null}
              {alive ? (
                <div className="grid grid-cols-2 gap-2">
                  <Action onClick={() => go("wrapup")} disabled={busy} primary>
                    수업 마무리 <span className="font-normal opacity-80">리포트 · 비공개 메모 · 숙제 한 번에</span>
                  </Action>
                  <Action onClick={() => go("report")} disabled={busy}>
                    리포트 자세히 쓰기
                  </Action>
                  <Action onClick={async () => (await ensureLesson({ tab: "homework", assign: "basic" })) && setAssignKind("basic")} disabled={busy}>
                    숙제·PDF 내기
                  </Action>
                  <Action onClick={async () => (await ensureLesson({ tab: "homework", assign: "FIX" })) && setAssignKind("FIX")} disabled={busy}>
                    FIX·PATCH 내기
                  </Action>
                  <Action onClick={() => setTab("schedule")} disabled={busy}>
                    일정 바꾸기·휴강
                  </Action>
                  <Action
                    onClick={() => run(() => calendar.complete(item.key, item.status !== "completed"), item.status === "completed" ? "예정으로 돌렸어요." : "수업 완료로 표시했어요.")}
                    disabled={busy}
                  >
                    {item.status === "completed" ? "완료 취소" : "수업 완료 표시"}
                  </Action>
                </div>
              ) : item.status === "cancelled" ? (
                <div className="grid grid-cols-2 gap-2">
                  <Action onClick={() => onMakeup(item)} primary>
                    보강 잡기
                  </Action>
                  <Action onClick={() => run(() => withOverlapCheck((allow) => calendar.restore(item.key, allow)), "취소를 되돌렸어요.")} disabled={busy}>
                    취소 되돌리기
                  </Action>
                </div>
              ) : (
                <p className="m-0 text-[15px] text-[#4A4A4A]">다른 시간으로 옮겨진 수업이에요. 옮겨 간 수업에서 리포트와 숙제를 관리해요.</p>
              )}
            </div>
          ) : null}

          {isLesson && tab === "wrapup" && lessonId ? (
            <LessonWrapup
              key={`w${lessonId}`}
              lessonId={lessonId}
              onDirty={setDirty}
              onDone={() => {
                loadDetail(lessonId);
                onChanged(item.key);
              }}
            />
          ) : null}

          {isLesson && tab === "report" && lessonId ? (
            <LessonEditor
              key={lessonId}
              lessonId={lessonId}
              students={students}
              onDirty={setDirty}
              onSaved={() => {
                loadDetail(lessonId);
                onChanged(item.key);
              }}
              onDeleted={() => {
                setLessonId(null);
                setTab("summary");
                onChanged(item.key);
              }}
            />
          ) : null}

          {isLesson && (tab === "wrapup" || tab === "report") && lessonId ? (
            <div className="border-t border-[#E6E6E6] pt-5">
              <ClassMaterialsBoard key={`m${lessonId}`} studentId={item.student_id} lessonId={lessonId} compact />
            </div>
          ) : null}

          {isLesson && tab === "homework" ? (
            <Homework
              detail={detail}
              onAssign={(k) => setAssignKind(k)}
              onChanged={() => {
                if (lessonId) loadDetail(lessonId);
                onChanged(item.key);
              }}
            />
          ) : null}

          {isLesson && tab === "schedule" ? <ScheduleForm item={item} busy={busy} run={run} /> : null}
        </div>
      </aside>

      {assignKind && lessonId ? (
        <div className="contents" onClick={(event) => event.stopPropagation()}>
        <CreateAssignmentDialog
          students={students.length ? students : [{ id: item.student_id, name: item.student_name, grade: "" }]}
          defaultStudent={item.student_id}
          defaultLesson={lessonId}
          initialKind={assignKind}
          lockStudent
          onClose={() => setAssignKind(null)}
          onCreated={() => {
            setAssignKind(null);
            loadDetail(lessonId);
            setNotice("숙제를 냈어요.");
            onChanged(item.key);
          }}
        />
        </div>
      ) : null}
    </div>
  );
}

function Tag({ children, tone = "plain" }: { children: React.ReactNode; tone?: "plain" | "ok" | "off" | "warn" | "gray" }) {
  const look = {
    plain: "bg-[#F2F2F2] text-[#333]",
    ok: "bg-[#E9F6EE] text-[#1E6E40]",
    off: "bg-[#F2F2F2] text-[#6E6E6E]",
    warn: "bg-[#FFF1E0] text-[#A04C00]",
    gray: "bg-[#EDEDED] text-[#4A4A4A]",
  }[tone];
  return <span className={`inline-flex h-6 items-center rounded-md px-2 font-semibold ${look}`}>{children}</span>;
}

function Action({ children, onClick, disabled, primary }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`min-h-12 rounded-xl px-3 text-[15px] font-semibold disabled:opacity-50 ${primary ? "col-span-2 min-h-14 bg-black text-[16px] text-white" : "border border-[#CFCFCF] bg-white"}`}
    >
      {children}
    </button>
  );
}

function DueSummary({ item, inStudentScreen }: { item: CalItem; inStudentScreen: boolean }) {
  return (
    <div className="flex flex-col gap-3 text-[15px]">
      <p className="m-0 flex items-center gap-2">
        {item.assignment_status ? <StatusTag status={item.assignment_status} /> : null}
        <span>
          {dayLabel(item.date)} {item.start} 마감
        </span>
      </p>
      <Link
        href={inStudentScreen ? `?tab=${item.series ? "fixpatch" : "assignments"}` : `/v2/teacher/students/${item.student_id}?tab=${item.series ? "fixpatch" : "assignments"}`}
        className="flex h-12 items-center justify-center rounded-xl border border-[#CFCFCF] font-semibold"
      >
        과제 확인하러 가기
      </Link>
    </div>
  );
}

function Homework({ detail, onAssign, onChanged }: { detail: AdminLessonDetail | null; onAssign: (k: Kind) => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!detail) return <p className="m-0 text-[15px] text-[#4A4A4A]">불러오는 중…</p>;

  const upload = async (assignmentId: number, e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setBusy(true);
    setError("");
    try {
      await materials.add(assignmentId, files);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "올리지 못했어요.");
    } finally {
      setBusy(false);
    }
  };
  const remove = async (assignmentId: number, id: number) => {
    if (!window.confirm("이 자료를 뺄까요? 학생 화면에서도 사라져요.")) return;
    setBusy(true);
    try {
      await materials.remove(assignmentId, id);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "빼지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2">
        <Action onClick={() => onAssign("basic")} primary>
          숙제·PDF 내기
        </Action>
        <Action onClick={() => onAssign("FIX")}>FIX·PATCH 내기</Action>
      </div>
      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}
      {detail.assignments.length ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {detail.assignments.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 rounded-xl border border-[#E6E6E6] p-4">
              <div className="flex items-start justify-between gap-3">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[15px] font-semibold">{a.series ? `${a.series} ${String(a.series_no ?? "").padStart(2, "0")} ` : ""}{a.title}</span>
                  <span className="text-[13px] text-[#5C5C5C]">{shortDateTime(a.due_at)} 마감{a.textbook_label ? `, ${a.textbook_label}` : ""}</span>
                </span>
                <StatusTag status={a.status} lateDays={a.late_days} />
              </div>
              {a.materials?.length ? (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {a.materials.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2 text-[14px]">
                      <a href={materials.adminUrl(m.id)} target="_blank" rel="noreferrer" className="truncate underline underline-offset-4">
                        {m.file_name}
                      </a>
                      <span className="flex flex-none items-center gap-2 text-[#5C5C5C]">
                        {fileSize(m.size)}
                        <button type="button" onClick={() => remove(a.id, m.id)} disabled={busy} className="h-8 rounded-md px-2 text-[13px] underline">
                          빼기
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {a.kind !== "mock" ? (
                <label className="flex h-10 cursor-pointer items-center justify-center rounded-[10px] border border-dashed border-[#BDBDBD] text-[14px]">
                  PDF·사진 자료 더하기
                  <input type="file" multiple accept="application/pdf,image/*" className="sr-only" onChange={(e) => upload(a.id, e)} disabled={busy} />
                </label>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[15px] text-[#4A4A4A]">이 수업에서 낸 숙제가 없어요.</p>
      )}
    </div>
  );
}

function ScheduleForm({
  item,
  busy,
  run,
}: {
  item: CalItem;
  busy: boolean;
  run: (fn: () => Promise<{ item_key: string } | null>, done: string) => Promise<void>;
}) {
  const [date, setDate] = useState(item.date);
  const [start, setStart] = useState(item.start ?? "18:00");
  const [end, setEnd] = useState(item.end ?? "20:00");
  const [scope, setScope] = useState<"one" | "following">("one");
  const [reason, setReason] = useState("");
  const [cancelKind, setCancelKind] = useState<"holiday" | "cancel">("holiday");
  const [cancelScope, setCancelScope] = useState<"one" | "following">("one");
  const [cancelReason, setCancelReason] = useState("");
  const alive = live(item);

  if (!alive)
    return <p className="m-0 text-[15px] text-[#4A4A4A]">{item.status === "cancelled" ? "취소된 수업이에요. 요약에서 보강을 잡거나 취소를 되돌릴 수 있어요." : "다른 시간으로 옮겨진 수업이에요."}</p>;

  const move = (e: FormEvent) => {
    e.preventDefault();
    run(
      () => withOverlapCheck((allow) => calendar.change({ key: item.key, scope, new_date: date, start_time: start, end_time: end, reason: reason || null, allow_overlap: allow })),
      scope === "following" ? "이 수업부터 이후 반복 일정을 바꿨어요." : "이번 수업만 옮겼어요.",
    );
  };
  const cancel = (e: FormEvent) => {
    e.preventDefault();
    const label = cancelKind === "holiday" ? "휴강" : "취소";
    if (cancelScope === "following" && !window.confirm(`이 수업부터 이후 반복 수업을 모두 ${label}할까요? 지난 수업과 기록은 그대로 남아요.`)) return;
    run(() => calendar.cancel({ key: item.key, scope: cancelScope, kind: cancelKind, reason: cancelReason || null }), cancelScope === "following" ? `이후 반복 수업을 ${label}했어요.` : `${label}했어요. 보강은 요약에서 잡을 수 있어요.`);
  };

  const field = "h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const seg = (on: boolean) => `h-11 rounded-[10px] px-3 text-[14px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`;

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={move} className="flex flex-col gap-3" aria-label="일정 바꾸기">
        <h3 className="m-0 text-[17px] font-bold">일정 바꾸기</h3>
        {item.fixed ? (
          <div role="radiogroup" aria-label="바꿀 범위" className="grid grid-cols-2 gap-2">
            <button type="button" role="radio" aria-checked={scope === "one"} onClick={() => setScope("one")} className={seg(scope === "one")}>
              이번 수업만
            </button>
            <button type="button" role="radio" aria-checked={scope === "following"} onClick={() => setScope("following")} className={seg(scope === "following")}>
              이후 전체
            </button>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input type="date" aria-label="날짜" className={field} value={date} onChange={(e) => setDate(e.target.value)} required />
          <input type="time" step={600} aria-label="시작" className={field} value={start} onChange={(e) => setStart(e.target.value)} required />
          <input type="time" step={600} aria-label="끝" className={field} value={end} onChange={(e) => setEnd(e.target.value)} required />
        </div>
        {scope === "following" ? (
          <p className="m-0 text-[14px] text-[#4A4A4A]">{dayLabel(item.date)} 수업부터 매주 이 요일·시간으로 바뀌어요. 그 전 수업과 기록은 그대로예요.</p>
        ) : null}
        <input className={field} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="사유 (선택): 학교 행사" aria-label="변경 사유" />
        <button type="submit" disabled={busy} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
          {scope === "following" ? "이후 전체 바꾸기" : "이번 수업만 옮기기"}
        </button>
      </form>

      <form onSubmit={cancel} className="flex flex-col gap-3 border-t border-[#EAEAEA] pt-5" aria-label="휴강·취소">
        <h3 className="m-0 text-[17px] font-bold">휴강·취소</h3>
        <div role="radiogroup" aria-label="종류" className="grid grid-cols-2 gap-2">
          <button type="button" role="radio" aria-checked={cancelKind === "holiday"} onClick={() => setCancelKind("holiday")} className={seg(cancelKind === "holiday")}>
            휴강
          </button>
          <button type="button" role="radio" aria-checked={cancelKind === "cancel"} onClick={() => setCancelKind("cancel")} className={seg(cancelKind === "cancel")}>
            취소
          </button>
        </div>
        {item.fixed ? (
          <div role="radiogroup" aria-label="범위" className="grid grid-cols-2 gap-2">
            <button type="button" role="radio" aria-checked={cancelScope === "one"} onClick={() => setCancelScope("one")} className={seg(cancelScope === "one")}>
              이번 수업만
            </button>
            <button type="button" role="radio" aria-checked={cancelScope === "following"} onClick={() => setCancelScope("following")} className={seg(cancelScope === "following")}>
              이후 전체 (반복 종료)
            </button>
          </div>
        ) : null}
        <input className={field} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="사유 (선택): 시험 기간" aria-label="취소 사유" />
        <button type="submit" disabled={busy} className="h-12 rounded-xl border border-[#B33F00] bg-white text-[15px] font-semibold text-[#B33F00] disabled:opacity-50">
          {cancelKind === "holiday" ? "휴강하기" : "취소하기"}
        </button>
      </form>
    </div>
  );
}
