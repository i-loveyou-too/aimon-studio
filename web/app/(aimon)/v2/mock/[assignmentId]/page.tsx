"use client";

import { ChangeEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CAUSE_LABEL, materials, mock, type Mark, type MockNote, type NoteCause, type StudentMock } from "@/lib/v2/api";
import { dueText, fileSize } from "@/lib/v2/format";
import { useStudentSession } from "@/lib/v2/session";
import { StudentNav } from "@/components/v2/student-nav";
import { StatusTag } from "@/components/v2/status-icon";
import { FileRows } from "@/components/v2/file-rows";
import { HandCircle, HandStar, HandX, PEN_RED } from "@/components/v2/hand";
import { PenText } from "@/components/v2/feedback-note";
import { AreaBars, ScoreLine, WrongList } from "@/components/v2/mock-bits";

const CIRCLED = ["①", "②", "③", "④", "⑤"];
const CAUSES: NoteCause[] = ["concept", "calc", "reading", "time", "etc"];

type NoteDraft = { cause: NoteCause | null; first_try: string; error_point: string; right_way: string; retry: "ok" | "help" | null };

function draftOf(n?: MockNote): NoteDraft {
  return {
    cause: n?.cause ?? null,
    first_try: n?.first_try ?? "",
    error_point: n?.error_point ?? "",
    right_way: n?.right_way ?? "",
    retry: n?.retry ?? null,
  };
}

const numOrNull = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? null : Math.round(Number(v)));

export default function V2MockPage() {
  const student = useStudentSession();
  const params = useParams<{ assignmentId: string }>();
  const assignmentId = Number(params.assignmentId);
  const [data, setData] = useState<StudentMock | null>(null);
  const [error, setError] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [score, setScore] = useState({ reported_score: "", reported_grade: "", percentile: "", minutes: "" });
  const [notes, setNotes] = useState<Record<number, NoteDraft>>({});
  const [dirtyNotes, setDirtyNotes] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");

  const absorb = useCallback((d: StudentMock) => {
    setData(d);
    setAnswers(Object.fromEntries(Object.entries(d.attempt.answers).map(([k, v]) => [String(k), v])));
    setScore({
      reported_score: d.attempt.reported_score?.toString() ?? "",
      reported_grade: d.attempt.reported_grade?.toString() ?? "",
      percentile: d.attempt.percentile?.toString() ?? "",
      minutes: d.attempt.minutes?.toString() ?? "",
    });
    const byNo: Record<number, NoteDraft> = {};
    d.notes.forEach((n) => (byNo[n.no] = draftOf(n)));
    setNotes(byNo);
    setDirtyNotes(new Set());
  }, []);

  useEffect(() => {
    if (!student) return;
    mock
      .view(student.id, assignmentId)
      .then(absorb)
      .catch((e) => setError(e instanceof Error ? e.message : "모의고사를 불러오지 못했어요."));
  }, [student, assignmentId, absorb]);

  const run = async (fn: () => Promise<StudentMock>, done?: string) => {
    setError("");
    setSaved("");
    setBusy(true);
    try {
      absorb(await fn());
      if (done) setSaved(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  if (!student) return null;
  if (!data) {
    return (
      <main className="mx-auto min-h-screen max-w-[480px] px-5 pb-28 pt-8">
        <BackLink />
        <p className="mt-6 text-[15px] text-[#4A4A4A]">{error || "불러오는 중이에요…"}</p>
        <StudentNav />
      </main>
    );
  }

  const { task, attempt, exam, assignment } = data;
  const modes = task.result_modes;
  const locked = attempt.status === "confirmed";
  const handed = !!attempt.result_submitted_at || locked;
  const noteOn = task.note_mode !== "none";
  const resultPayload = (submit: boolean) => ({
    answers,
    reported_score: numOrNull(score.reported_score),
    reported_grade: numOrNull(score.reported_grade),
    std_score: attempt.std_score,
    percentile: numOrNull(score.percentile),
    minutes: numOrNull(score.minutes),
    submit,
  });

  return (
    <main className="mx-auto min-h-screen max-w-[480px] px-5 pb-32 pt-8">
      <BackLink />
      <header className="mt-5 flex flex-col gap-2">
        <p className="m-0 text-[14px] text-[#5C5C5C]">
          {[assignment.lesson_label, exam.kind_label, `${exam.question_count}문항 ${exam.total_points}점`].filter(Boolean).join(", ")}
        </p>
        <h1 className="m-0 text-[26px] font-bold leading-[1.35] tracking-[-0.035em]">{assignment.title}</h1>
        {assignment.title !== exam.title ? <p className="m-0 text-[15px] text-[#4A4A4A]">{exam.title}</p> : null}
        <StatusTag status={assignment.status} lateDays={assignment.late_days} size="md" />
      </header>

      <dl className="m-0 mt-5 flex flex-col gap-1 text-[15px]">
        <div className="flex gap-2">
          <dt className="w-[84px] flex-none text-[#5C5C5C]">응시 결과</dt>
          <dd className="m-0">{attempt.result_submitted_at ? "냈어요" : `${dueText(task.result_due_at)}까지`}</dd>
        </div>
        {noteOn ? (
          <div className="flex gap-2">
            <dt className="w-[84px] flex-none text-[#5C5C5C]">오답노트</dt>
            <dd className="m-0">
              {attempt.note_submitted_at
                ? "냈어요"
                : `${dueText(task.note_due_at ?? task.result_due_at)}까지${task.note_mode === "optional" ? ", 쓰고 싶으면" : ""}`}
            </dd>
          </div>
        ) : null}
      </dl>

      {assignment.status === "resubmit" && assignment.teacher_memo ? (
        <p className="m-0 mt-5 text-[15px] leading-[1.55]" style={{ color: PEN_RED }}>림쌤: {assignment.teacher_memo}</p>
      ) : null}

      <div className="mt-5">
        <FileRows
          ariaLabel="시험지와 자료"
          items={[
            ...(assignment.mock_files?.length
              ? assignment.mock_files.map((f) => ({ id: f.id, name: f.file_name, label: f.purpose === "paper" ? "시험지" : "해설지", size: f.size, type: f.content_type }))
              : [
                  ...(exam.paper_file_id ? [{ id: exam.paper_file_id, name: "시험지", label: "시험지", size: undefined, type: "application/pdf" }] : []),
                  ...(exam.solution_file_id ? [{ id: exam.solution_file_id, name: "해설지", label: "해설지", size: undefined, type: "application/pdf" }] : []),
                ]
            ).map((f) => ({
              key: `p${f.id}`,
              name: f.name,
              label: f.label,
              size: f.size,
              contentType: f.type,
              openUrl: mock.fileUrl(student.id, f.id),
              downloadUrl: mock.fileUrl(student.id, f.id, true),
            })),
            ...(assignment.materials ?? []).map((m) => ({
              key: `m${m.id}`,
              name: m.file_name,
              label: "받은 자료",
              size: m.size,
              contentType: m.content_type,
              openUrl: materials.studentUrl(student.id, m.id),
              downloadUrl: materials.studentUrl(student.id, m.id, true),
            })),
          ]}
        />
      </div>

      {data.result ? <SharedResult data={data} /> : null}
      {locked && !data.result ? (
        <p className="m-0 mt-8 rounded-xl bg-[#F5F5F5] px-4 py-3 text-[15px] leading-[1.55]">림쌤이 성적을 확정했어요. 결과를 보여 주면 여기에 분석이 나와요.</p>
      ) : null}

      {/* STEP 1 */}
      {!locked ? (
        <section className="mt-10 flex flex-col gap-5" aria-labelledby="step1">
          <h2 id="step1" className="m-0 flex items-baseline gap-2 text-[20px] font-bold tracking-[-0.02em]">
            <span className="text-[15px] font-semibold text-[#5C5C5C]">1단계</span>
            응시 결과
          </h2>

          {handed && data.provisional_score !== null ? (
            <p className="m-0 text-[15px] leading-[1.55]">
              가채점 <b className="text-[18px]">{data.provisional_score}점</b>
              <span className="text-[#4A4A4A]"> / {exam.total_points}점. 림쌤이 확인하면 확정돼요.</span>
            </p>
          ) : null}

          {modes.includes("answers") ? (
            <AnswerSheet
              questions={data.questions}
              answers={answers}
              showMarks={handed}
              onChange={(no, v) => setAnswers((cur) => {
                const next = { ...cur };
                if (v) next[String(no)] = v;
                else delete next[String(no)];
                return next;
              })}
            />
          ) : null}

          {modes.includes("score") ? (
            <fieldset className="m-0 grid grid-cols-3 gap-2 border-0 p-0">
              <legend className="mb-2 p-0 text-[15px] font-semibold">점수로 내기</legend>
              <NumField label="원점수" value={score.reported_score} onChange={(v) => setScore((s) => ({ ...s, reported_score: v }))} />
              <NumField label="등급" value={score.reported_grade} onChange={(v) => setScore((s) => ({ ...s, reported_grade: v }))} />
              <NumField label="백분위" value={score.percentile} onChange={(v) => setScore((s) => ({ ...s, percentile: v }))} />
            </fieldset>
          ) : null}

          <label className="flex items-center gap-3 text-[15px]">
            <span className="flex-none font-semibold">풀이 시간</span>
            <input
              inputMode="numeric"
              value={score.minutes}
              onChange={(e) => setScore((s) => ({ ...s, minutes: e.target.value.replace(/[^0-9]/g, "") }))}
              className="h-11 w-20 rounded-[10px] border border-[#DADADA] px-3 text-right text-[16px] outline-none focus:border-black"
              aria-describedby="minutes-help"
            />
            <span id="minutes-help" className="text-[#4A4A4A]">
              분 (적고 싶으면)
            </span>
          </label>

          {modes.includes("files") ? (
            <FilePicker
              studentId={student.id}
              title="시험지나 답안지 사진"
              files={data.files.filter((f) => f.purpose === "result")}
              busy={busy}
              onPick={(files) => run(() => mock.upload(student.id, assignmentId, "result", files))}
              onRemove={(id) => run(() => mock.removeFile(student.id, assignmentId, id))}
            />
          ) : null}

          <div className="grid grid-cols-[1fr_1.4fr] gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => mock.saveResult(student.id, assignmentId, resultPayload(false)), "임시저장했어요.")}
              className="h-12 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
            >
              임시저장
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => mock.saveResult(student.id, assignmentId, resultPayload(true)), "응시 결과를 냈어요.")}
              className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
            >
              {attempt.result_submitted_at ? "고쳐서 다시 내기" : "응시 결과 내기"}
            </button>
          </div>
        </section>
      ) : null}

      {attempt.result_submitted_at && !locked ? (
        <section className="mt-10 flex flex-col gap-3" aria-labelledby="assignment-files">
          <h2 id="assignment-files" className="m-0 text-[20px] font-bold tracking-[-0.02em]">과제에 파일 더 내기</h2>
          <p className="m-0 text-[14px] leading-[1.55] text-[#4A4A4A]">응시 결과를 제출했어요. 필요한 PDF나 사진을 점수와 함께 선생님께 보낼 수 있어요.</p>
          <FilePicker
            studentId={student.id}
            title="함께 제출할 PDF·사진"
            files={data.files.filter((f) => f.purpose === "assignment")}
            busy={busy}
            onPick={(files) => run(() => mock.upload(student.id, assignmentId, "assignment", files))}
            onRemove={(id) => run(() => mock.removeFile(student.id, assignmentId, id))}
          />
        </section>
      ) : null}

      {/* STEP 2 */}
      {noteOn && !locked ? (
        <section className="mt-12 flex flex-col gap-5" aria-labelledby="step2">
          <h2 id="step2" className="m-0 flex items-baseline gap-2 text-[20px] font-bold tracking-[-0.02em]">
            <span className="text-[15px] font-semibold text-[#5C5C5C]">2단계</span>
            오답노트
          </h2>
          <p className="m-0 text-[15px] leading-[1.6] text-[#333]">
            종이나 태블릿에 쓴 걸 사진으로 올려도 되고, 아래에 바로 써도 돼요. 다 칠 필요는 없어요.
          </p>

          <FilePicker
            studentId={student.id}
            title="손글씨 오답노트"
            files={data.files.filter((f) => f.purpose === "note")}
            busy={busy}
            onPick={(files) => run(() => mock.upload(student.id, assignmentId, "note", files))}
            onRemove={(id) => run(() => mock.removeFile(student.id, assignmentId, id))}
          />

          {data.note_targets.length === 0 ? (
            <p className="m-0 text-[15px] text-[#4A4A4A]">
              {handed ? "틀린 문항이 없어요. 쓰고 싶은 문항이 있으면 손글씨로 올려 주세요." : "응시 결과를 내면 틀린 문항이 여기에 생겨요."}
            </p>
          ) : (
            <ol className="m-0 flex list-none flex-col gap-4 p-0">
              {data.note_targets.map((no) => (
                <NoteCard
                  key={no}
                  studentId={student.id}
                  no={no}
                  mark={data.questions.find((q) => q.no === no)}
                  draft={notes[no] ?? draftOf()}
                  saved={data.notes.find((n) => n.no === no)}
                  dirty={dirtyNotes.has(no)}
                  busy={busy}
                  similar={data.similar[String(no)] ?? []}
                  onChange={(d) => {
                    setNotes((cur) => ({ ...cur, [no]: d }));
                    setDirtyNotes((cur) => new Set(cur).add(no));
                  }}
                  onSave={() => run(() => mock.saveNote(student.id, assignmentId, no, notes[no] ?? draftOf()), `${no}번을 저장했어요.`)}
                />
              ))}
            </ol>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                for (const no of Array.from(dirtyNotes)) await mock.saveNote(student.id, assignmentId, no, notes[no]);
                return mock.submitNotes(student.id, assignmentId);
              }, "오답노트를 냈어요.")
            }
            className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
          >
            {attempt.note_submitted_at ? "고쳐서 다시 내기" : "오답노트 내기"}
          </button>
        </section>
      ) : null}

      <div aria-live="polite" className="mt-5 min-h-[24px] text-[15px]">
        {error ? <p className="m-0 text-[#B33F00]">{error}</p> : saved ? <p className="m-0 text-[#1E8E4E]">{saved}</p> : null}
      </div>

      <StudentNav />
    </main>
  );
}

function BackLink() {
  return (
    <Link href="/v2/assignments" className="inline-flex h-10 items-center gap-1 text-[15px] text-[#333]">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M15 6l-6 6 6 6" />
      </svg>
      과제
    </Link>
  );
}

function NumField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1 text-[14px] text-[#4A4A4A]">
      {label}
      <input
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ""))}
        className="h-12 rounded-[10px] border border-[#DADADA] px-3 text-[17px] font-semibold text-black outline-none focus:border-black"
      />
    </label>
  );
}

/** OMR-like sheet. Choice questions get five buttons, short answers get a number box. */
function AnswerSheet({
  questions,
  answers,
  showMarks,
  onChange,
}: {
  questions: Mark[];
  answers: Record<string, string>;
  showMarks: boolean;
  onChange: (no: number, value: string) => void;
}) {
  const filled = questions.filter((q) => answers[String(q.no)]).length;
  return (
    <fieldset className="m-0 flex flex-col border-0 p-0">
      <legend className="mb-2 flex w-full items-baseline justify-between p-0">
        <span className="text-[15px] font-semibold">답안</span>
        <span className="text-[14px] text-[#5C5C5C]">
          {filled} / {questions.length}문항
        </span>
      </legend>
      <ol className="m-0 list-none border-t border-[#E6E6E6] p-0">
        {questions.map((q) => {
          const mine = answers[String(q.no)] ?? "";
          const mark = showMarks ? q.correct : null;
          return (
            <li key={q.no} className="flex min-h-[54px] items-center gap-3 border-b border-[#EFEFEF] py-[6px]">
              <span className="relative flex w-11 flex-none flex-col items-center leading-tight">
                <span className="text-[16px] font-bold">{q.no}</span>
                <span className="text-[11px] text-[#6E6E6E]">{q.points}점</span>
                {mark === true ? <HandCircle size={40} className="absolute -top-[6px] left-[2px]" /> : null}
                {mark === false ? <HandX size={34} className="absolute -top-[3px] left-[5px]" /> : null}
              </span>
              {q.form === "choice" ? (
                <span className="flex flex-1 justify-between gap-1" role="radiogroup" aria-label={`${q.no}번 답`}>
                  {CIRCLED.map((c, i) => {
                    const v = String(i + 1);
                    const on = mine === v;
                    return (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={`${q.no}번 ${v}번`}
                        onClick={() => onChange(q.no, on ? "" : v)}
                        className={`flex h-10 w-10 items-center justify-center rounded-full text-[19px] ${on ? "bg-black text-white" : "text-[#333] hover:bg-[#F2F2F2]"}`}
                      >
                        {c}
                      </button>
                    );
                  })}
                </span>
              ) : (
                <input
                  inputMode="numeric"
                  aria-label={`${q.no}번 답`}
                  value={mine}
                  onChange={(e) => onChange(q.no, e.target.value.replace(/[^0-9/-]/g, ""))}
                  placeholder="답"
                  className="h-11 w-28 rounded-[10px] border border-[#DADADA] px-3 text-[17px] font-semibold outline-none focus:border-black"
                />
              )}
            </li>
          );
        })}
      </ol>
      {showMarks ? (
        <p className="m-0 mt-2 text-[13px] text-[#5C5C5C]">초록 동그라미는 맞은 문항, 빨간 X는 틀린 문항이에요. 확정 전에는 답을 고칠 수 있어요.</p>
      ) : null}
    </fieldset>
  );
}

function FilePicker({
  studentId,
  title,
  files,
  busy,
  onPick,
  onRemove,
}: {
  studentId: number;
  title: string;
  files: StudentMock["files"];
  busy: boolean;
  onPick: (files: File[]) => void;
  onRemove: (id: number) => void;
}) {
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (list.length) onPick(list);
  };
  return (
    <div className="flex flex-col gap-[10px]">
      <span className="text-[15px] font-semibold">{title}</span>
      {files.map((f) => (
        <div key={f.id} className="flex items-center gap-[14px] rounded-[14px] bg-[#F5F5F5] py-3 pl-3 pr-1">
          <span className="flex h-[46px] w-9 flex-none items-end justify-center rounded bg-white pb-[5px] text-[10px] font-semibold text-[#8F3200] shadow-[inset_0_0_0_1px_#D4D4D4]">
            {f.content_type === "application/pdf" ? "PDF" : "사진"}
          </span>
          <a href={mock.fileUrl(studentId, f.id)} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 flex-col gap-[3px]">
            <span className="truncate text-[15px] font-semibold">{f.file_name}</span>
            <span className="text-[14px] text-[#5C5C5C]">{fileSize(f.size)}</span>
          </a>
          <a href={mock.fileUrl(studentId, f.id, true)} download={f.file_name} aria-label={`${f.file_name} 받기`} className="flex h-11 items-center px-3 text-[14px] font-semibold text-[#4A4A4A]">
            받기
          </a>
          <button type="button" onClick={() => onRemove(f.id)} disabled={busy} className="h-11 px-3 text-[14px] font-semibold text-[#4A4A4A]">
            지우기
          </button>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        <label className="flex h-[64px] cursor-pointer items-center justify-center gap-2 rounded-[14px] border border-[#DADADA] bg-white text-[15px] font-semibold" aria-disabled={busy}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 8h3l2-2.5h6L17 8h3v11H4z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          사진 찍기
          <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={pick} disabled={busy} />
        </label>
        <label className="flex h-[64px] cursor-pointer items-center justify-center gap-2 rounded-[14px] border border-[#DADADA] bg-white text-[15px] font-semibold" aria-disabled={busy}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3h8l4 4v14H6z" />
            <path d="M14 3v4h4" />
          </svg>
          파일 고르기
          <input type="file" accept="application/pdf,image/*" multiple className="sr-only" onChange={pick} disabled={busy} />
        </label>
      </div>
    </div>
  );
}

function NoteCard({
  studentId,
  no,
  mark,
  draft,
  saved,
  dirty,
  busy,
  similar,
  onChange,
  onSave,
}: {
  studentId: number;
  no: number;
  mark?: Mark;
  draft: NoteDraft;
  saved?: MockNote;
  dirty: boolean;
  busy: boolean;
  similar: StudentMock["similar"][string];
  onChange: (d: NoteDraft) => void;
  onSave: () => void;
}) {
  const area = (key: "first_try" | "error_point" | "right_way", label: string, hint: string) => (
    <label className="flex flex-col gap-[6px]">
      <span className="text-[14px] font-semibold">{label}</span>
      <textarea
        rows={2}
        value={draft[key]}
        onChange={(e) => onChange({ ...draft, [key]: e.target.value })}
        placeholder={hint}
        className="resize-y rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.55] outline-none focus:border-black"
      />
    </label>
  );
  return (
    <li id={`note-${no}`} className="flex flex-col gap-4 rounded-2xl border border-[#E3E3E3] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="m-0 text-[18px] font-bold">
          {no}번
          {mark ? <span className="ml-2 text-[14px] font-normal text-[#5C5C5C]">{[`${mark.points}점`, mark.unit].filter(Boolean).join(", ")}</span> : null}
        </h3>
        {mark?.mine ? <span className="text-[14px] text-[#4A4A4A]">낸 답 {mark.mine}</span> : mark && mark.correct === false ? <span className="text-[14px] text-[#4A4A4A]">빈칸</span> : null}
      </div>

      {saved?.teacher_check ? (
        <p className="m-0 flex gap-2 text-[15px] leading-[1.6]" style={{ color: PEN_RED }}>
          <HandStar size={20} rotate={-8} className="mt-[2px] flex-none" />
          <span>
            림쌤: <PenText text={saved.teacher_check} />
          </span>
        </p>
      ) : null}

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-[14px] font-semibold">왜 틀렸나요</legend>
        <div className="flex flex-wrap gap-[6px]">
          {CAUSES.map((c) => {
            const on = draft.cause === c;
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                onClick={() => onChange({ ...draft, cause: on ? null : c })}
                className={`h-10 rounded-lg px-3 text-[14px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`}
              >
                {CAUSE_LABEL[c]}
              </button>
            );
          })}
        </div>
      </fieldset>

      {area("first_try", "처음엔 어떻게 풀었나요", "처음 떠올린 방법")}
      {area("error_point", "어디서 놓쳤나요", "막힌 곳이나 실수한 곳")}
      {area("right_way", "다시 풀 때는 이렇게", "올바른 접근")}

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-[14px] font-semibold">다시 풀어 봤나요</legend>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["ok", "혼자 맞혔어요"],
              ["help", "아직 설명이 필요해요"],
            ] as const
          ).map(([v, label]) => {
            const on = draft.retry === v;
            return (
              <button
                key={v}
                type="button"
                aria-pressed={on}
                onClick={() => onChange({ ...draft, retry: on ? null : v })}
                className={`h-11 rounded-xl text-[14px] ${on ? "border-2 border-black font-semibold" : "border border-[#DADADA]"}`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>

      {similar.length ? (
        <div className="flex flex-col gap-2 border-t border-[#EFEFEF] pt-3">
          <span className="text-[14px] font-semibold">같은 단원 다른 시험 문항</span>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            {similar.map((s) => (
              <li key={s.question_id} className="flex flex-wrap items-baseline gap-x-2">
                {s.paper_file_id ? (
                  <a href={mock.fileUrl(studentId, s.paper_file_id)} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-4">
                    {s.exam_title} {s.no}번
                  </a>
                ) : (
                  <span className="font-semibold">
                    {s.exam_title} {s.no}번
                  </span>
                )}
                <span className="text-[#5C5C5C]">
                  {s.points}점{s.rate !== null ? `, 정답률 ${s.rate}%` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <button
        type="button"
        onClick={onSave}
        disabled={busy || !dirty}
        className="h-11 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-40"
      >
        {dirty ? `${no}번 저장` : "저장됨"}
      </button>
    </li>
  );
}

function SharedResult({ data }: { data: StudentMock }) {
  const r = data.result!;
  const checks = useMemo(() => data.notes.filter((n) => n.teacher_check), [data.notes]);
  return (
    <section className="mt-9 flex flex-col gap-7" aria-labelledby="result-title">
      <h2 id="result-title" className="m-0 text-[20px] font-bold tracking-[-0.02em]">
        림쌤이 확정한 결과
      </h2>
      <ScoreLine
        score={r.score}
        total={r.total}
        grade={r.grade}
        percentile={r.percentile}
        prevScore={r.prev_score}
        prevTitle={r.prev_title}
        average={r.average}
        takers={r.takers}
                correctCount={r.correct_count}
                gradedCount={r.graded_count}
      />
      {r.teacher_note ? (
        <div className="v2-graph rounded-md border border-[#E3DED0] px-[18px] py-5">
          <p className="m-0 whitespace-pre-line text-[16px] leading-[1.75]">
            <PenText text={r.teacher_note} />
          </p>
        </div>
      ) : null}
      {r.areas.length ? (
        <div className="flex flex-col gap-3">
          <h3 className="m-0 text-[16px] font-semibold">영역별 점수</h3>
          <AreaBars areas={r.areas} />
        </div>
      ) : null}
      {r.detailed ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-[16px] font-semibold">틀린 문항 {r.wrong.length}개</h3>
          <WrongList wrong={r.wrong} />
        </div>
      ) : (
        <p className="m-0 text-[14px] text-[#5C5C5C]">점수만 냈던 시험이라 문항별 분석은 없어요.</p>
      )}
      {checks.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-[16px] font-semibold">오답노트 첨삭</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {checks.map((n) => (
              <li key={n.no} className="text-[15px] leading-[1.6]">
                <b>{n.no}번</b> <span style={{ color: PEN_RED }}><PenText text={n.teacher_check!} /></span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
