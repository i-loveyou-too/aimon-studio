"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import type { StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import {
  fixpatch,
  materials,
  mock,
  textbooks,
  v2,
  type FixSource,
  type LessonBrief,
  type MockExamRow,
  type MockTask,
  type StudentTextbook,
  type TextbookRange,
} from "@/lib/v2/api";
import { TextbookPicker, autoTitle } from "@/components/v2/textbook-picker";
import { addDays, shortDateTime, ymd } from "@/lib/v2/format";
import { DuePicker } from "@/components/v2/due-picker";
import { MockExamEditor } from "@/components/v2/mock-import/import-editor";
import { CustomStart, RecordForm } from "@/components/v2/mock-import/student-mock-tab";
import { ResponsiveDialog } from "@/components/v2/responsive-dialog";

export type Kind = "basic" | "FIX" | "PATCH" | "mock";

export type AssignmentPreset = { kind?: Kind; name?: string; description?: string; sources?: FixSource[] };

const KINDS: { key: Kind; label: string }[] = [
  { key: "basic", label: "일반" },
  { key: "FIX", label: "FIX" },
  { key: "PATCH", label: "PATCH" },
  { key: "mock", label: "모의고사" },
];

const RESULT_OPTIONS: { key: MockTask["result_modes"][number]; label: string; hint: string }[] = [
  { key: "answers", label: "답안 입력", hint: "1번부터 답을 넣으면 자동 채점" },
  { key: "score", label: "점수 입력", hint: "원점수, 등급, 백분위만" },
  { key: "files", label: "사진·PDF", hint: "시험지나 답안지를 찍어서" },
];

export function CreateAssignmentDialog({
  students,
  defaultStudent,
  defaultLesson = null,
  initialKind = "basic",
  preset,
  lockStudent = false,
  defaultExam = null,
  onClose,
  onCreated,
}: {
  students: AdminStudentSummary[];
  defaultStudent: number | null;
  defaultLesson?: number | null;
  initialKind?: Kind;
  preset?: AssignmentPreset;
  /** 학생 화면·수업에서 열 때: 학생은 바꿀 수 없어요. */
  lockStudent?: boolean;
  /** 모의고사: 미리 고른 시험지 */
  defaultExam?: number | null;
  onClose: () => void;
  /** message: what happened, for the toast (기본은 "과제를 냈어요.") */
  onCreated: (message?: string) => void;
}) {
  const [kind, setKind] = useState<Kind>(preset?.kind ?? initialKind);
  const [studentId, setStudentId] = useState<number | "">(defaultStudent ?? students[0]?.id ?? "");
  const [lessons, setLessons] = useState<LessonBrief[]>([]);
  const [lessonId, setLessonId] = useState<number | "">(defaultLesson ?? "");
  const [title, setTitle] = useState(preset?.name ?? "");
  const [description, setDescription] = useState(preset?.description ?? "");
  const [nextNo, setNextNo] = useState<{ FIX: number; PATCH: number } | null>(null);
  const [tb, setTb] = useState<TextbookRange | null>(null);
  const [tbBook, setTbBook] = useState<StudentTextbook | undefined>(undefined);
  const [due, setDue] = useState(`${addDays(ymd(new Date()), 3)}T18:00`);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [createdAssignmentId, setCreatedAssignmentId] = useState<number | null>(null);
  const requestIds = useRef<Partial<Record<Kind, string>>>({});
  const requestIdFor = (assignmentKind: Kind) => {
    requestIds.current[assignmentKind] ??= crypto.randomUUID();
    return requestIds.current[assignmentKind]!;
  };

  // 모의고사
  const [exams, setExams] = useState<MockExamRow[] | null>(null);
  const [examId, setExamId] = useState<number | "">("");
  const [modes, setModes] = useState<MockTask["result_modes"]>(["answers"]);
  const [noteMode, setNoteMode] = useState<MockTask["note_mode"]>("required");
  const [noteScope, setNoteScope] = useState<MockTask["note_scope"]>("wrong");
  const [noteItems, setNoteItems] = useState("");
  const [noteDue, setNoteDue] = useState(`${addDays(ymd(new Date()), 5)}T18:00`);
  // 시험지가 아직 없으면 이 창에서 바로 올리거나, 성적만 기록해요.
  const [mockSrc, setMockSrc] = useState<"pick" | "new" | "record" | "later">("pick");
  const [importing, setImporting] = useState<number | null>(null);
  const [resumeImport, setResumeImport] = useState<number | null>(null);
  const [pickAfter, setPickAfter] = useState<number | null>(null);

  useEffect(() => {
    if (studentId === "") return;
    v2.admin.lessons(studentId).then(setLessons).catch(() => setLessons([]));
  }, [studentId]);

  useEffect(() => {
    if (studentId === "") return;
    fixpatch.next(studentId).then(setNextNo).catch(() => setNextNo(null));
  }, [studentId]);

  // 공용 시험지 + 이 학생의 개인 시험지
  useEffect(() => {
    if (kind !== "mock" || studentId === "") return;
    let live = true;
    Promise.all([mock.exams(), mock.exams(undefined, "student", studentId).catch(() => [] as MockExamRow[])])
      .then(([common, own]) => {
        if (!live) return;
        const rows = [...own.filter((x) => !x.record_only), ...common];
        setExams(rows);
        const want = pickAfter ?? defaultExam;
        setExamId((cur) =>
          pickAfter && rows.some((r) => r.id === pickAfter) ? pickAfter : cur !== "" && rows.some((r) => r.id === cur) ? cur : want && rows.some((r) => r.id === want) ? want : rows[0]?.id ?? "",
        );
        if (!rows.length) setMockSrc((m) => (m === "pick" ? "later" : m));
      })
      .catch(() => live && setExams([]));
    return () => {
      live = false;
    };
  }, [kind, studentId, defaultExam, pickAfter]);

  const exam = exams?.find((e) => e.id === examId) ?? null;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (studentId === "") return;
    setError("");
    setSaving(true);
    try {
      let created: { id: number } | null = createdAssignmentId === null ? null : { id: createdAssignmentId };
      if (created) {
        // A retry after an attachment upload failure reuses the already-created assignment.
      } else if (kind === "basic") {
        created = await textbooks.createAssignment({
          client_request_id: requestIdFor(kind),
          student_id: studentId,
          lesson_id: lessonId === "" ? null : lessonId,
          title: title.trim() || autoTitle(tbBook, tb) || "과제", // 비워도 등록
          description: description.trim() || undefined,
          due_at: `${due}:00+09:00`,
          textbook: tb ?? undefined,
        });
      } else if (kind === "FIX" || kind === "PATCH") {
        created = await fixpatch.create({
          client_request_id: requestIdFor(kind),
          student_id: studentId,
          series: kind,
          name: title.trim() || autoTitle(tbBook, tb) || (kind === "FIX" ? "오답 교정" : "보충"),
          description: description.trim() || undefined,
          lesson_id: lessonId === "" ? null : lessonId,
          due_at: `${due}:00+09:00`,
          sources: preset?.sources ?? [],
          textbook: tb ?? undefined,
        });
      } else {
        if (examId === "" && mockSrc !== "later") throw new Error("시험지를 고르거나 나중에 연결을 선택해 주세요.");
        created = await mock.assign({
          client_request_id: requestIdFor(kind),
          student_id: studentId,
          exam_id: mockSrc === "later" || examId === "" ? null : examId,
          lesson_id: lessonId === "" ? null : lessonId,
          title: title.trim() || undefined,
          description: description.trim() || undefined,
          result_modes: modes,
          note_mode: noteMode,
          note_scope: noteScope,
          note_items: noteItems
            .split(/[,\s]+/)
            .map((x) => Number(x))
            .filter((n) => Number.isInteger(n) && n > 0),
          result_due_at: `${due}:00+09:00`,
          note_due_at: noteMode === "none" ? null : `${noteDue}:00+09:00`,
        });
      }
      if (created && files.length) {
        try {
          await materials.add(created.id, files);
        } catch (err) {
          // Keep the form and file selection so retry won't create a duplicate homework.
          setCreatedAssignmentId(created.id);
          setError(`과제는 등록됐어요. 자료 업로드를 다시 시도해 주세요: ${err instanceof Error ? err.message : ""}`);
          return;
        }
      }
      setCreatedAssignmentId(null);
      delete requestIds.current[kind];
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "과제를 내지 못했어요.");
    } finally {
      setSaving(false);
    }
  };

  const field = "v2-field h-12 w-full rounded-xl text-[15px]";
  const seg = (on: boolean) => `h-11 rounded-[10px] text-[15px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`;
  const canSubmit = studentId !== "" && (kind === "mock" ? (examId !== "" || mockSrc === "later") && modes.length > 0 : true); // 이름은 비워도 돼요
  const tbTitle = autoTitle(tbBook, tb);
  const series = kind === "FIX" || kind === "PATCH" ? kind : null;
  const sub = kind === "mock" && (mockSrc === "new" || mockSrc === "record");
  const nextLesson = lessons.find((l) => new Date(l.starts_at).getTime() > Date.now())?.starts_at ?? null;

  return (
    <>
      {importing === null ? <ResponsiveDialog labelledBy="create-title" onClose={onClose} className="flex min-w-0 flex-col gap-4 overflow-x-hidden">
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <h2 id="create-title" className="m-0 text-[21px] font-bold">
          과제 내기
        </h2>
        <div role="radiogroup" aria-label="과제 종류" className="grid grid-cols-4 gap-2">
          {KINDS.map((k) => (
            <button key={k.key} type="button" role="radio" aria-checked={kind === k.key} disabled={createdAssignmentId !== null && kind !== k.key} onClick={() => setKind(k.key)} className={`${seg(kind === k.key)} disabled:opacity-50`}>
              {k.label}
            </button>
          ))}
        </div>
        {series ? (
          <p className="m-0 text-[14px] leading-[1.5] text-[#4A4A4A]">
            {series === "FIX" ? "FIX는 틀린 문제를 다시 잡는 오답 교정이에요." : "PATCH는 빈 개념을 채우는 보충이에요."}{" "}
            {nextNo ? (
              <>
                이 학생은 <b className="text-black">{series} {String(nextNo[series]).padStart(2, "0")}</b>로 나가요.
              </>
            ) : null}
          </p>
        ) : null}
        {preset?.sources?.length ? (
          <p className="m-0 text-[14px] text-[#4A4A4A]">
            출처:{" "}
            {preset.sources
              .map((s) => (s.kind === "mock" ? `${s.exam_title ?? "모의고사"}${s.nos?.length ? ` ${s.nos.join(", ")}번` : ""}` : s.label))
              .filter(Boolean)
              .join(", ")}
          </p>
        ) : null}

        {lockStudent ? (
          <p className="m-0 text-[15px]">
            <span className="font-semibold">학생</span> {students.find((s) => s.id === studentId)?.name ?? ""}
          </p>
        ) : (
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">학생</span>
          <select
            className={field}
            value={studentId}
            onChange={(e) => {
              setLessonId("");
              setStudentId(e.target.value ? Number(e.target.value) : "");
            }}
          >
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.grade})
              </option>
            ))}
          </select>
        </label>
        )}
        {sub ? null : (
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">어느 수업의 과제인가요</span>
          <select className={field} value={lessonId} onChange={(e) => setLessonId(e.target.value ? Number(e.target.value) : "")}>
            <option value="">수업과 상관없음</option>
            {lessons.map((l) => (
              <option key={l.id} value={l.id}>
                {shortDateTime(l.starts_at)} {l.title}
              </option>
            ))}
          </select>
        </label>
        )}

        {kind !== "mock" && studentId !== "" ? (
          <TextbookPicker
            studentId={studentId}
            value={tb}
            onChange={(r, b) => {
              setTb(r);
              setTbBook(b);
            }}
          />
        ) : null}

        {kind === "mock" ? (
          <div className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">시험지</span>
            <div role="radiogroup" aria-label="시험지 고르는 방법" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  ["pick", "등록된 시험지"],
                  ["new", "새로 올리기"],
                  ["record", "성적만 기록"],
                  ["later", "나중에 연결"],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={mockSrc === k} onClick={() => setMockSrc(k)} className={`${seg(mockSrc === k)} text-[14px]`}>
                  {label}
                </button>
              ))}
            </div>
            {mockSrc === "later" ? (
              <p className="m-0 rounded-xl bg-[#F5F4EF] p-3 text-[13px] leading-[1.55] text-[#4A4A4A]">모의고사 과제를 먼저 내고, 나중에 과제 수정에서 등록한 시험지를 연결할 수 있어요.</p>
            ) : mockSrc === "new" ? (
              <p className="m-0 text-[13px] leading-[1.5] text-[#5C5C5C]">시험지 PDF·정답표를 올리면 문항표를 만들어요. 검토하고 등록하면서 이 학생에게 바로 낼 수 있어요.</p>
            ) : mockSrc === "record" ? (
              <p className="m-0 text-[13px] leading-[1.5] text-[#5C5C5C]">학교·학원에서 본 시험 점수만 남겨요. 과제는 만들지 않아요.</p>
            ) : exams && !exams.length ? (
              <p className="m-0 text-[15px] text-[#4A4A4A]">등록한 시험지가 없어요. &quot;새로 올리기&quot;로 바로 등록할 수 있어요.</p>
            ) : (
              <select id="exam" className={field} value={examId} onChange={(e) => setExamId(e.target.value ? Number(e.target.value) : "")}>
                {(exams ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.owner_student_id ? "[개인] " : ""}
                    {x.title} ({x.question_count}문항)
                  </option>
                ))}
              </select>
            )}
            {exam && mockSrc === "pick" ? (
              <span className="text-[13px] text-[#5C5C5C]">
                {exam.kind_label}
                {exam.has_cuts ? ", 등급컷 있음" : ", 등급컷 없이 점수 중심"}
              </span>
            ) : null}
          </div>
        ) : null}

        {sub ? null : (
          <>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">
            과제 이름{kind === "mock" ? " (비우면 시험지 이름)" : series ? ` (번호는 ${series} ${nextNo ? String(nextNo[series]).padStart(2, "0") : ""}로 붙어요)` : ""}
          </span>
          <input
            className={field}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === "mock" ? (mockSrc === "later" ? "모의고사 과제" : exam?.title ?? "실전 모의고사 1회") : tbTitle ? `비우면 "${tbTitle}"` : series ? '비우면 "오답 교정"' : '비우면 "과제"'}
            required={false}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">학생에게 보일 설명</span>
          <input
            className={field}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={kind === "mock" ? "100분 재고 한 번에 풀어 주세요." : "6문항을 풀이 과정까지 써서 올려 주세요."}
          />
        </label>

        {kind === "mock" ? (
          <>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 p-0 text-[15px] font-semibold">응시 결과는 이렇게 받아요 (여러 개 가능)</legend>
              {RESULT_OPTIONS.map((o) => {
                const on = modes.includes(o.key);
                return (
                  <label key={o.key} className={`flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl px-3 ${on ? "border-2 border-black" : "border border-[#DADADA]"}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => setModes((cur) => (on ? cur.filter((m) => m !== o.key) : [...cur, o.key]))}
                      className="h-5 w-5 accent-black"
                    />
                    <span className="flex flex-col">
                      <span className="text-[15px] font-semibold">{o.label}</span>
                      <span className="text-[13px] text-[#5C5C5C]">{o.hint}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 p-0 text-[15px] font-semibold">오답노트</legend>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    ["required", "꼭 내기"],
                    ["optional", "쓰고 싶으면"],
                    ["none", "안 받기"],
                  ] as const
                ).map(([v, label]) => (
                  <button key={v} type="button" aria-pressed={noteMode === v} onClick={() => setNoteMode(v)} className={seg(noteMode === v)}>
                    {label}
                  </button>
                ))}
              </div>
              {noteMode !== "none" ? (
                <>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    <button type="button" aria-pressed={noteScope === "wrong"} onClick={() => setNoteScope("wrong")} className={seg(noteScope === "wrong")}>
                      틀린 문항 전부
                    </button>
                    <button type="button" aria-pressed={noteScope === "picked"} onClick={() => setNoteScope("picked")} className={seg(noteScope === "picked")}>
                      문항 골라서
                    </button>
                  </div>
                  {noteScope === "picked" ? (
                    <label className="flex flex-col gap-2">
                      <span className="text-[14px] text-[#4A4A4A]">문항 번호 (쉼표로)</span>
                      <input className={field} value={noteItems} onChange={(e) => setNoteItems(e.target.value)} placeholder="14, 21, 29" inputMode="numeric" />
                    </label>
                  ) : null}
                </>
              ) : null}
            </fieldset>
          </>
        ) : null}

        {kind !== "mock" ? (
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">
              자료 PDF·사진 <span className="font-normal text-[#5C5C5C]">학생이 받아 볼 학습지 (선택)</span>
            </span>
            <input
              type="file"
              multiple
              accept="application/pdf,image/*"
              onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))}
              className="text-[14px] file:mr-3 file:h-10 file:rounded-[10px] file:border file:border-[#DADADA] file:bg-white file:px-3 file:text-[14px]"
            />
            {files.length ? <span className="text-[13px] text-[#5C5C5C]">{files.map((f) => f.name).join(", ")}</span> : null}
          </label>
        ) : null}

        <DuePicker id="create-due" value={due} onChange={setDue} nextLessonIso={nextLesson} label={kind === "mock" ? "응시 결과 마감" : "마감"} />
        {kind === "mock" && noteMode !== "none" ? (
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">오답노트 마감</span>
            <input className={field} type="datetime-local" value={noteDue} onChange={(e) => setNoteDue(e.target.value)} required />
          </label>
        ) : null}
          </>
        )}

        {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}
        {sub ? null : (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <button type="button" onClick={onClose} className="h-12 rounded-xl bg-[#F0F0F0] text-[15px] font-semibold">
              닫기
            </button>
            <button type="submit" disabled={saving || !canSubmit} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
              {saving ? "내는 중" : kind === "mock" ? "모의고사 내기" : series ? `${series} 내기` : "과제 내기"}
            </button>
          </div>
        )}
      </form>

      {/* These have their own forms, so they sit after the 과제 form, not inside it. */}
      {sub && studentId !== "" ? (
        <>
          {mockSrc === "new" ? (
            <>
              {resumeImport !== null ? (
                <button type="button" onClick={() => setImporting(resumeImport)} className="h-11 rounded-xl border border-[#DADADA] bg-white text-[14px] font-semibold">
                  저장한 시험지 이어서 작성
                </button>
              ) : null}
              <CustomStart studentId={studentId} onStarted={(id) => { setResumeImport(null); setImporting(id); }} />
            </>
          ) : (
            <RecordForm studentId={studentId} onDone={(t) => onCreated(`"${t}" 성적을 기록했어요.`)} />
          )}
          <button type="button" onClick={onClose} className="h-12 rounded-xl bg-[#F0F0F0] text-[15px] font-semibold">
            닫기
          </button>
        </>
      ) : null}
      </ResponsiveDialog> : null}

      {importing !== null ? (
        <div className="fixed inset-0 z-[60] overflow-y-auto bg-[#FAFAF7] p-4 md:p-8">
          <div className="mx-auto max-w-[1280px]">
            <MockExamEditor
              importId={importing}
              students={students}
              allowAssign={false}
              onBack={() => { setResumeImport(importing); setImporting(null); }}
              onFinished={(r) => {
                if (r.assignment) {
                  onCreated(`"${r.exam.title}"을 등록하고 과제로 냈어요.`);
                  return;
                }
                // Registered without handing it out: back to this form with the new 시험지 picked.
                setImporting(null);
                setResumeImport(null);
                setMockSrc("pick");
                setPickAfter(r.exam.id);
              }}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
