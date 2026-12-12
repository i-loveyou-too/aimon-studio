"use client";

import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  mock,
  mockImport,
  type ImportAssign,
  type ImportDraft,
  type ImportMeta,
  type ImportRow,
  type MockExamDetail,
  type MockExamInput,
  type Assignment,
  type StudentPick,
} from "@/lib/v2/api";
import { addDays, ymd } from "@/lib/v2/format";
import { blankRow, checkRows, normAnswer, parseAnswers, parsePoints } from "@/components/v2/mock-import/rows";

const FORMS: { key: ImportRow["form"]; label: string }[] = [
  { key: "choice", label: "객관식" },
  { key: "short", label: "단답형" },
  { key: "essay", label: "서술형" },
];
const LEVELS = ["", "하", "중", "상", "최상"];
const STAGE_MARK: Record<string, string> = { pending: "○", running: "…", done: "✓", skipped: "–", failed: "!" };

type Bulk = { big_unit: string; unit: string; difficulty: string; points: string; form: "" | ImportRow["form"] };

function detailDraft(exam: MockExamDetail): ImportDraft {
  const now = new Date().toISOString();
  return {
    id: exam.id, scope: exam.owner_student_id ? "student" : "common",
    student_id: exam.owner_student_id ?? null, student_name: exam.owner_name ?? null,
    status: "ready", stages: [],
    meta: { title: exam.title, subject: exam.subject, held_on: exam.held_on, kind: exam.kind,
      elective: exam.elective, question_count: exam.question_count, total_points: exam.total_points,
      grade_cuts: exam.grade_cuts, memo: exam.memo },
    questions: exam.questions.map((q) => ({ ...q, answer_status: q.answer_status ?? (q.answer ? "verified" : "unverified"),
      answer_from: "exam", big_unit: q.big_unit ?? null, concept: q.concept ?? null,
      difficulty: q.difficulty ?? null, source_note: q.source_note ?? null })),
    issues: [], notes: [], error: null,
    files: exam.files.map((f) => ({ id: f.id, purpose: f.purpose === "paper" ? "paper" : "answer",
      file_name: f.file_name, content_type: f.content_type, size: f.size })),
    source_text: null, exam_id: exam.id, copied_from_exam_id: null, ai_enabled: false, model: "",
    usage: { runs: 0, cached: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 },
    created_at: now, updated_at: now,
  };
}

function examInput(meta: ImportMeta, rows: ImportRow[]): MockExamInput {
  return { title: (meta.title ?? "").trim(), held_on: meta.held_on, kind: meta.kind,
    subject: meta.subject || "수학", elective: meta.elective, grade_cuts: meta.grade_cuts, memo: meta.memo,
    questions: rows.map((r) => ({ no: r.no, form: r.form, answer: r.answer.trim(), answer_status: r.answer_status,
      points: r.points, area: r.area, unit: r.unit, qtype: r.qtype, public_rate: r.public_rate,
      big_unit: r.big_unit, concept: r.concept, difficulty: r.difficulty, source_note: r.source_note })) };
}

/**
 * 시험지 가져오기 검토 화면. Left: the PDF the teacher uploaded. Right: the question table,
 * editable like a spreadsheet, with bulk tools, live checks, partial re-analysis, 임시 저장, and
 * 등록 (+ 바로 과제로 내기). AI answers stay 확인 필요 until confirmed and are never auto graded.
 */
export function MockExamEditor({
  importId,
  existingExamId,
  students,
  onFinished,
  onBack,
  allowAssign = true,
}: {
  importId?: number;
  existingExamId?: number;
  students: StudentPick[];
  /** false when the homework is made elsewhere (과제 한꺼번에 등록): only register the 시험지 */
  allowAssign?: boolean;
  onFinished: (r: { exam: MockExamDetail; assignment: Assignment | null }) => void;
  onBack?: () => void;
}) {
  const activeImportId = importId ?? 0;
  const [draft, setDraft] = useState<ImportDraft | null>(null);
  const [existingDetail, setExistingDetail] = useState<MockExamDetail | null>(null);
  const [meta, setMeta] = useState<ImportMeta | null>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [viewer, setViewer] = useState<"paper" | "answer" | "text">("paper");
  const [showSource, setShowSource] = useState(true);
  const [answerText, setAnswerText] = useState("");
  const [pointsText, setPointsText] = useState("");
  const [bulk, setBulk] = useState<Bulk>({ big_unit: "", unit: "", difficulty: "", points: "", form: "" });
  const [assignOn, setAssignOn] = useState(allowAssign);
  const [assignTo, setAssignTo] = useState<number | "">("");
  const [due, setDue] = useState(`${addDays(ymd(new Date()), 7)}T22:00`);
  const [modes, setModes] = useState<ImportAssign["result_modes"]>(["answers"]);
  const [noteMode, setNoteMode] = useState<ImportAssign["note_mode"]>("required");
  const polling = useRef<ReturnType<typeof setTimeout> | null>(null);

  const absorb = useCallback((d: ImportDraft, keepTable = false) => {
    setDraft(d);
    if (!keepTable) {
      setMeta(d.meta);
      setRows(d.questions);
      setDirty(false);
    }
    if (d.files.length && !d.files.some((f) => f.purpose === "paper")) setViewer(d.files[0].purpose);
    if (!d.files.length) setViewer("text");
  }, []);

  const poll = useCallback(async () => {
    try {
      if (existingExamId !== undefined) {
        const exam = await mock.exam(existingExamId);
        setExistingDetail(exam);
        absorb(detailDraft(exam));
      } else {
        const d = await mockImport.get(activeImportId);
        absorb(d);
        if (d.status === "analyzing") polling.current = setTimeout(poll, 1200);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "불러오지 못했어요.");
    }
  }, [activeImportId, existingExamId, absorb]);

  useEffect(() => {
    poll();
    return () => {
      if (polling.current) clearTimeout(polling.current);
    };
  }, [poll]);

  useEffect(() => {
    if (draft && assignTo === "" && draft.student_id) setAssignTo(draft.student_id);
  }, [draft, assignTo]);

  const issues = useMemo(() => checkRows(rows, meta?.question_count, meta?.total_points), [rows, meta]);
  const flagged = useMemo(() => {
    const m: Record<number, string[]> = {};
    issues.forEach((i) => i.nos.forEach((n) => (m[n] ||= []).push(i.code)));
    return m;
  }, [issues]);

  if (!draft || !meta) return <p className="text-[15px] text-[#4A4A4A]">{error || "불러오는 중…"}</p>;

  const analyzing = draft.status === "analyzing";
  const done = draft.status === "done";
  const locked = analyzing || done || busy;
  const total = rows.reduce((s, r) => s + (r.points ?? 0), 0);
  const allPoints = rows.length > 0 && rows.every((r) => r.points !== null);
  const unverified = rows.filter((r) => r.form !== "essay" && (!r.answer || r.answer_status !== "verified")).length;

  const editAt = (idx: number, patch: Partial<ImportRow>) => {
    setRows((rs) => rs.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
    setDirty(true);
    setNotice("");
  };
  const setAnswerAt = (idx: number, v: string) => {
    const a = normAnswer(v);
    editAt(idx, { answer: a, answer_status: a ? "verified" : "unverified", answer_from: "manual" });
  };
  const toggle = (no: number) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(no)) n.delete(no);
      else n.add(no);
      return n;
    });
  const selNos = Array.from(sel).sort((a, b) => a - b);
  const targets = selNos.length ? selNos : rows.map((r) => r.no);

  const applyAnswers = () => {
    const parsed = parseAnswers(answerText, selNos[0] ?? 1);
    if (!parsed) return setError("정답을 읽지 못했어요. 1.③ 2.⑤ 또는 35241 처럼 넣어 주세요.");
    let n = 0;
    setRows((rs) => {
      const by = new Map(rs.map((r) => [r.no, r]));
      Object.entries(parsed).forEach(([k, v]) => {
        const no = Number(k);
        const cur = by.get(no) ?? blankRow(no);
        const a = normAnswer(v);
        by.set(no, { ...cur, answer: a, answer_status: a ? "verified" : "unverified", answer_from: "manual", form: cur.form === "choice" && a && !["1", "2", "3", "4", "5"].includes(a) ? "short" : cur.form });
        n++;
      });
      return Array.from(by.values()).sort((a, b) => a.no - b.no);
    });
    setDirty(true);
    setError("");
    setNotice(`정답 ${n}개를 넣었어요. 직접 넣은 정답은 확인된 정답으로 채점해요.`);
  };
  const applyPoints = () => {
    const parsed = parsePoints(pointsText, targets);
    if (!parsed) return setError("배점을 읽지 못했어요. 3 또는 2,3,4 또는 1-10:3 처럼 넣어 주세요.");
    setRows((rs) => rs.map((r) => (parsed[r.no] !== undefined ? { ...r, points: parsed[r.no] || null } : r)));
    setDirty(true);
    setError("");
    setNotice(`배점을 ${Object.keys(parsed).length}문항에 넣었어요.`);
  };
  const applyBulk = () => {
    if (!selNos.length) return setError("먼저 바꿀 문항을 골라 주세요.");
    setRows((rs) =>
      rs.map((r) =>
        sel.has(r.no)
          ? {
              ...r,
              big_unit: bulk.big_unit.trim() ? bulk.big_unit.trim() : r.big_unit,
              unit: bulk.unit.trim() ? bulk.unit.trim() : r.unit,
              difficulty: bulk.difficulty || r.difficulty,
              points: bulk.points.trim() ? Number(bulk.points) || null : r.points,
              form: bulk.form || r.form,
            }
          : r,
      ),
    );
    setDirty(true);
    setError("");
    setNotice(`${selNos.length}문항을 한꺼번에 바꿨어요.`);
  };
  const confirmAnswers = (yes: boolean) => {
    setRows((rs) => rs.map((r) => (targets.includes(r.no) && r.answer ? { ...r, answer_status: yes ? "verified" : "unverified" } : r)));
    setDirty(true);
    setNotice(yes ? "정답을 확인했어요. 이제 자동 채점에 써요." : "확인 필요로 돌렸어요.");
  };
  const resize = (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > 100) return;
    setRows((rs) => {
      const keep = rs.filter((r) => r.no <= n);
      const have = new Set(keep.map((r) => r.no));
      for (let i = 1; i <= n; i++) if (!have.has(i)) keep.push(blankRow(i));
      return keep.sort((a, b) => a.no - b.no);
    });
    setMeta({ ...meta, question_count: n });
    setDirty(true);
  };
  const removeSelected = () => {
    if (!selNos.length || !window.confirm(`${selNos.join(", ")}번을 표에서 뺄까요?`)) return;
    setRows((rs) => rs.filter((r) => !sel.has(r.no)));
    setSel(new Set());
    setDirty(true);
  };

  const call = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    call(async () => {
      if (existingExamId !== undefined) {
        const exam = await mock.updateExam(existingExamId, examInput(meta, rows));
        setExistingDetail(exam);
        absorb(detailDraft(exam));
        setNotice("시험지 변경 내용을 저장했어요.");
      } else {
        absorb(await mockImport.save(activeImportId, meta, rows));
        setNotice("임시 저장했어요. 나중에 이어서 검토할 수 있어요.");
      }
    });
  const reanalyze = (nos: number[], force = false) =>
    call(async () => {
      if (existingExamId !== undefined) return;
      if (dirty) await mockImport.save(activeImportId, meta, rows);
      const d = await mockImport.analyze(activeImportId, { nos, force });
      absorb(d);
      if (d.status === "analyzing") polling.current = setTimeout(poll, 900);
    });
  const replaceFile = (purpose: "paper" | "answer", e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    call(async () => {
      if (existingExamId !== undefined) {
        const detail = await mock.examFile(existingExamId, purpose === "paper" ? "paper" : "solution", f);
        setExistingDetail(detail);
        absorb(detailDraft(detail), false);
      } else {
        if (dirty) await mockImport.save(activeImportId, meta, rows);
        absorb(await mockImport.addFile(activeImportId, purpose, f), false);
      }
      setViewer(purpose);
      setNotice("파일을 바꿨어요. 다시 분석하면 표에 반영돼요.");
    });
  };
  const finish = () => {
    const dup = issues.find((i) => i.code === "duplicate");
    if (dup) return setError(`겹치는 번호(${dup.nos.join(", ")})를 먼저 고쳐 주세요.`);
    const assign = assignOn && assignTo !== "";
    if (unverified && !window.confirm(`정답 확인이 필요한 ${unverified}문항은 자동 채점하지 않아요. 이대로 등록할까요?`)) return;
    call(async () => {
      if (existingExamId !== undefined) {
        const exam = await mock.updateExam(existingExamId, examInput(meta, rows));
        setExistingDetail(exam);
        absorb(detailDraft(exam));
        setNotice("시험지를 저장했어요.");
        onFinished({ exam, assignment: null });
        return;
      }
      const r = await mockImport.finalize(activeImportId, {
        meta,
        questions: rows,
        assign: assign ? { result_modes: modes, note_mode: noteMode, result_due_at: `${due}:00+09:00` } : null,
        assign_student_id: draft.scope === "common" && assign ? Number(assignTo) : null,
      });
      onFinished(r);
    });
  };

  const leaveEditor = async () => {
    if (!onBack) return;
    if (dirty) {
      if (!window.confirm("작성한 시험지 변경을 임시 저장하고 돌아갈까요?")) return;
      setBusy(true);
      setError("");
      try {
        if (existingExamId !== undefined) {
          const exam = await mock.updateExam(existingExamId, examInput(meta, rows));
          setExistingDetail(exam);
          absorb(detailDraft(exam));
        }
        else absorb(await mockImport.save(activeImportId, meta, rows));
      } catch (e) {
        setError(e instanceof Error ? e.message : "임시 저장하지 못했어요. 화면에 입력한 내용은 유지했어요.");
        return;
      } finally {
        setBusy(false);
      }
    }
    onBack();
  };

  const field = "v2-field h-10 w-full min-w-0 text-[14px]";
  const cell = "h-9 w-full min-w-0 rounded-md border border-transparent bg-transparent px-[6px] text-[14px] outline-none hover:border-[#DADADA] focus:border-black focus:bg-white";
  const btn = "h-10 rounded-[10px] border border-[#CFCFCF] bg-white px-3 text-[14px] font-medium disabled:opacity-50";
  const paper = draft.files.find((f) => f.purpose === "paper");
  const answerFile = draft.files.find((f) => f.purpose === "answer");
  const shownFile = viewer === "paper" ? paper : viewer === "answer" ? answerFile : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          {onBack ? (
            <button type="button" onClick={leaveEditor} disabled={busy} className="self-start text-[14px] text-[#4A4A4A] underline underline-offset-4 disabled:opacity-50">
              {existingExamId !== undefined ? "시험지 목록으로 돌아가기" : allowAssign ? "모의고사로 돌아가기" : "과제 목록으로 돌아가기"}
            </button>
          ) : null}
          <h2 className="m-0 text-[22px] font-bold tracking-[-0.03em]">{existingExamId !== undefined ? "시험지 편집" : draft.copied_from_exam_id ? "시험지 복제" : "시험지 가져오기"}: 검토</h2>
          <p className="m-0 text-[14px] text-[#4A4A4A]">
            {draft.scope === "student" ? `${draft.student_name ?? ""} 학생 전용 시험지` : "공용 시험지"}
            {draft.usage.runs || draft.usage.cached
              ? `, AI ${draft.usage.runs}회${draft.usage.cached ? ` (캐시 ${draft.usage.cached}회)` : ""}, 토큰 ${draft.usage.input_tokens.toLocaleString()}+${draft.usage.output_tokens.toLocaleString()}, 약 $${draft.usage.cost_usd.toFixed(4)}, ${(draft.usage.latency_ms / 1000).toFixed(1)}초`
              : ", AI 안 씀"}
          </p>
          {existingDetail ? <p className="m-0 text-[14px] text-[#4A4A4A]">응시 {existingDetail.takers}명{existingDetail.stats.average !== null ? ` · 평균 ${existingDetail.stats.average}점` : ""}</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={save} disabled={locked || !dirty} className={btn}>
            {existingExamId !== undefined ? "변경 저장" : "임시 저장"}
          </button>
          <button type="button" onClick={() => reanalyze([], true)} disabled={locked || !draft.ai_enabled || (!draft.files.length && !draft.source_text)} className={btn} title={draft.ai_enabled ? "" : "GEMINI_API_KEY가 없어요"}>
            전체 다시 분석
          </button>
        </div>
      </div>

      {analyzing || draft.stages.some((s) => s.state === "failed") ? (
        <ol className="m-0 flex flex-wrap gap-x-5 gap-y-2 rounded-xl bg-[#F6F6F6] px-4 py-3 text-[14px]" aria-live="polite" aria-label="분석 단계">
          {draft.stages.map((s) => (
            <li key={s.key} className={`flex items-center gap-[6px] ${s.state === "running" ? "font-semibold" : s.state === "pending" ? "text-[#8A8A8A]" : s.state === "failed" ? "text-[#B33F00]" : ""}`}>
              <span aria-hidden="true">{STAGE_MARK[s.state]}</span>
              {s.label}
              {s.detail ? <span className="text-[13px] font-normal text-[#5C5C5C]">({s.detail})</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {draft.error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-[#FFF2E8] px-4 py-3 text-[15px] text-[#7A3A00]" role="alert">
          <p className="m-0 min-w-0 flex-1">{draft.error}</p>
          {(() => {
            const missing = issues.find((i) => i.code === "missing")?.nos ?? [];
            if (analyzing || !draft.ai_enabled) return null;
            if (missing.length && rows.length)
              return (
                <button type="button" onClick={() => reanalyze(missing)} disabled={locked} className="h-10 rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white disabled:opacity-50">
                  빠진 {missing.length}문항만 다시 읽기
                </button>
              );
            if (!rows.length && (draft.files.length || draft.source_text))
              return (
                <button type="button" onClick={() => reanalyze([], true)} disabled={locked} className="h-10 rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white disabled:opacity-50">
                  다시 분석
                </button>
              );
            return null;
          })()}
        </div>
      ) : null}
      {draft.notes.length ? (
        <ul className="m-0 list-disc pl-5 text-[14px] text-[#4A4A4A]">
          {draft.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      ) : null}

      <div className="flex min-w-0 flex-col gap-4 xl:flex-row">
        {/* 원본 */}
        <section aria-label="원본" className={`flex min-w-0 flex-col gap-2 xl:sticky xl:top-4 xl:w-[42%] xl:flex-none xl:self-start`}>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setShowSource((v) => !v)} className="text-[14px] font-semibold underline underline-offset-4 xl:hidden">
              {showSource ? "원본 접기" : "원본 보기"}
            </button>
            {(["paper", "answer", "text"] as const).map((k) => {
              const has = k === "paper" ? paper : k === "answer" ? answerFile : draft.source_text;
              if (!has) return null;
              return (
                <button key={k} type="button" aria-pressed={viewer === k} onClick={() => setViewer(k)} className={`h-9 rounded-[10px] px-3 text-[13px] ${viewer === k ? "bg-black font-semibold text-white" : "border border-[#DADADA]"}`}>
                  {k === "paper" ? "시험지" : k === "answer" ? "정답·해설지" : "붙여 넣은 글"}
                </button>
              );
            })}
            {!done ? (
              <>
                <label className={`${btn} flex cursor-pointer items-center`}>
                  {paper ? "시험지 바꾸기" : "시험지 PDF 올리기"}
                  <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => replaceFile("paper", e)} disabled={locked} />
                </label>
                <label className={`${btn} flex cursor-pointer items-center`}>
                  {answerFile ? "정답지 바꾸기" : "정답지 올리기"}
                  <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => replaceFile("answer", e)} disabled={locked} />
                </label>
              </>
            ) : null}
          </div>
          <div className={`${showSource ? "" : "hidden"} xl:block`}>
            {shownFile ? (
              shownFile.content_type.startsWith("image/") ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={existingExamId !== undefined ? mock.adminFileUrl(shownFile.id) : mockImport.fileUrl(activeImportId, shownFile.id)} alt={shownFile.file_name} className="w-full rounded-xl border border-[#E0E0E0]" />
              ) : (
                <iframe title={shownFile.file_name} src={existingExamId !== undefined ? mock.adminFileUrl(shownFile.id) : mockImport.fileUrl(activeImportId, shownFile.id)} className="h-[60vh] w-full rounded-xl border border-[#E0E0E0] xl:h-[78vh]" />
              )
            ) : draft.source_text ? (
              <pre className="m-0 max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-xl border border-[#E0E0E0] bg-[#FAFAFA] p-4 text-[13px] leading-[1.6] xl:max-h-[78vh]">{draft.source_text}</pre>
            ) : (
              <p className="m-0 rounded-xl border border-dashed border-[#D0D0D0] px-4 py-8 text-center text-[14px] text-[#4A4A4A]">원본 파일이 없어요. 표에 직접 넣어도 돼요.</p>
            )}
          </div>
        </section>

        {/* 표 */}
        <section aria-label="문항 표" className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[13px] font-semibold">시험 이름</span>
              <input className={field} value={meta.title ?? ""} onChange={(e) => (setMeta({ ...meta, title: e.target.value }), setDirty(true))} disabled={done} placeholder="11월 실전 모의고사 3회" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">시행일</span>
              <input type="date" className={field} value={meta.held_on ?? ""} onChange={(e) => (setMeta({ ...meta, held_on: e.target.value || null }), setDirty(true))} disabled={done} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">문항 수</span>
              <input type="number" min={1} max={100} className={field} value={meta.question_count ?? rows.length} onChange={(e) => resize(Number(e.target.value))} disabled={locked} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">과목</span>
              <input className={field} value={meta.subject ?? ""} onChange={(e) => (setMeta({ ...meta, subject: e.target.value }), setDirty(true))} disabled={done} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">종류</span>
              <select className={field} value={meta.kind} onChange={(e) => (setMeta({ ...meta, kind: e.target.value as ImportMeta["kind"] }), setDirty(true))} disabled={done}>
                <option value="private">사설·학원</option>
                <option value="class">수업용 실전</option>
                <option value="official">평가원·교육청</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">선택과목</span>
              <select className={field} value={meta.elective ?? ""} onChange={(e) => (setMeta({ ...meta, elective: e.target.value || null }), setDirty(true))} disabled={done}>
                <option value="">없음</option><option value="확률과 통계">확률과 통계</option><option value="미적분">미적분</option><option value="기하">기하</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">총점 (선택)</span>
              <input type="number" className={field} value={meta.total_points ?? ""} placeholder="100" onChange={(e) => (setMeta({ ...meta, total_points: e.target.value ? Number(e.target.value) : null }), setDirty(true))} disabled={done} />
            </label>
            <p className="m-0 self-end pb-2 text-[13px] text-[#4A4A4A]">
              {rows.length}문항{allPoints ? `, 배점 합 ${total}점` : rows.some((r) => r.points !== null) ? `, 배점 일부만 있음` : ", 배점 없음 (정답 수로 봐요)"}
            </p>
            <label className="flex flex-col gap-1 sm:col-span-2 lg:col-span-4">
              <span className="text-[13px] font-semibold">메모 (선생님만 볼 수 있어요)</span>
              <textarea className="v2-field min-h-20 resize-y" value={meta.memo ?? ""} onChange={(e) => (setMeta({ ...meta, memo: e.target.value || null }), setDirty(true))} disabled={done} />
            </label>
            <fieldset className="m-0 grid grid-cols-4 gap-2 border-0 p-0 sm:col-span-2 sm:grid-cols-8 lg:col-span-4">
              <legend className="mb-1 text-[13px] font-semibold">등급컷 (각 등급의 최저 원점수, 모르면 비워 두세요)</legend>
              {Array.from({ length: 8 }, (_, i) => (
                <label key={i} className="flex flex-col gap-1 text-[12px] text-[#5C5C5C]">
                  {i + 1}등급
                  <input className={field} inputMode="numeric" value={meta.grade_cuts[i] ?? ""} disabled={done} onChange={(e) => {
                    const grade_cuts = Array.from({ length: 8 }, (_, j) => meta.grade_cuts[j] ?? null);
                    grade_cuts[i] = e.target.value.trim() ? Number(e.target.value.replace(/\D/g, "")) : null;
                    setMeta({ ...meta, grade_cuts }); setDirty(true);
                  }} />
                </label>
              ))}
            </fieldset>
          </div>

          {issues.length ? (
            <ul className="m-0 flex list-none flex-col gap-1 rounded-xl border border-[#F0D3C2] bg-[#FFF8F4] p-3 text-[14px]" aria-label="확인할 것">
              {issues.map((i) => (
                <li key={i.code} className="flex flex-wrap items-baseline gap-2">
                  <span>{i.message}</span>
                  {i.nos.length ? (
                    <button type="button" onClick={() => setSel(new Set(i.nos.filter((n) => rows.some((r) => r.no === n))))} className="text-[13px] font-semibold underline underline-offset-2">
                      {i.nos.slice(0, 12).join(", ")}
                      {i.nos.length > 12 ? ` 외 ${i.nos.length - 12}` : ""}번 고르기
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : rows.length ? (
            <p className="m-0 text-[14px] text-[#1E8E4E]">확인할 것이 없어요.</p>
          ) : null}

          {!done ? (
            <details className="rounded-xl border border-[#E6E6E6] p-3" open={rows.length > 0}>
              <summary className="cursor-pointer text-[15px] font-semibold">한꺼번에 넣기·바꾸기 {selNos.length ? `(고른 문항 ${selNos.length}개)` : ""}</summary>
              <div className="mt-3 flex flex-col gap-3">
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex min-w-[220px] flex-1 flex-col gap-1">
                    <span className="text-[13px] font-semibold">정답 일괄 입력</span>
                    <input className={field} value={answerText} onChange={(e) => setAnswerText(e.target.value)} placeholder="1.③ 2.⑤ 21번 17 또는 35241 15 22" />
                  </label>
                  <button type="button" onClick={applyAnswers} disabled={locked || !answerText.trim()} className={btn}>
                    정답 넣기
                  </button>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex min-w-[220px] flex-1 flex-col gap-1">
                    <span className="text-[13px] font-semibold">배점 일괄 입력 {selNos.length ? "(고른 문항)" : "(전체)"}</span>
                    <input className={field} value={pointsText} onChange={(e) => setPointsText(e.target.value)} placeholder="3 또는 2,2,3,3,4 또는 1-10:3, 11-20:4" />
                  </label>
                  <button type="button" onClick={applyPoints} disabled={locked || !pointsText.trim()} className={btn}>
                    배점 넣기
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <input className={field} aria-label="대단원" placeholder="대단원" value={bulk.big_unit} onChange={(e) => setBulk({ ...bulk, big_unit: e.target.value })} />
                  <input className={field} aria-label="소단원" placeholder="소단원" value={bulk.unit} onChange={(e) => setBulk({ ...bulk, unit: e.target.value })} />
                  <select className={field} aria-label="난이도" value={bulk.difficulty} onChange={(e) => setBulk({ ...bulk, difficulty: e.target.value })}>
                    <option value="">난이도</option>
                    {LEVELS.filter(Boolean).map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <input className={field} aria-label="배점" placeholder="배점" inputMode="numeric" value={bulk.points} onChange={(e) => setBulk({ ...bulk, points: e.target.value })} />
                  <select className={field} aria-label="형식" value={bulk.form} onChange={(e) => setBulk({ ...bulk, form: e.target.value as Bulk["form"] })}>
                    <option value="">형식</option>
                    {FORMS.map((f) => (
                      <option key={f.key} value={f.key}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={applyBulk} disabled={locked || !selNos.length} className={btn}>
                    고른 문항에 적용
                  </button>
                  <button type="button" onClick={() => confirmAnswers(true)} disabled={locked} className={btn}>
                    {selNos.length ? "고른 문항" : "모든"} 정답 확인 완료
                  </button>
                  <button type="button" onClick={() => confirmAnswers(false)} disabled={locked} className={btn}>
                    확인 필요로 돌리기
                  </button>
                  <button
                    type="button"
                    onClick={() => reanalyze(selNos)}
                    disabled={locked || !selNos.length || !draft.ai_enabled || (!draft.files.length && !draft.source_text)}
                    className={btn}
                    title={draft.ai_enabled ? "고른 문항만 AI로 다시 읽어요" : "GEMINI_API_KEY가 없어요"}
                  >
                    고른 문항만 다시 분석
                  </button>
                  <button type="button" onClick={() => (setRows((rs) => [...rs, blankRow((rs.at(-1)?.no ?? 0) + 1)]), setDirty(true))} disabled={locked} className={btn}>
                    문항 추가
                  </button>
                  <button type="button" onClick={removeSelected} disabled={locked || !selNos.length} className={btn}>
                    고른 문항 빼기
                  </button>
                  {selNos.length ? (
                    <button type="button" onClick={() => setSel(new Set())} className="h-10 px-2 text-[14px] underline">
                      고르기 해제
                    </button>
                  ) : null}
                </div>
              </div>
            </details>
          ) : null}

          <div className="overflow-x-auto rounded-xl border border-[#E0E0E0]">
            <table className="w-full min-w-[980px] border-collapse text-[14px]">
              <thead className="bg-[#FAFAFA] text-left text-[12px] font-semibold text-[#5C5C5C]">
                <tr>
                  <th className="w-9 p-2">
                    <input
                      type="checkbox"
                      aria-label="모두 고르기"
                      checked={rows.length > 0 && sel.size === rows.length}
                      onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.no)) : new Set())}
                      className="h-4 w-4 accent-black"
                    />
                  </th>
                  <th className="w-12 p-2">번호</th>
                  <th className="w-[92px] p-2">형식</th>
                  <th className="w-[120px] p-2">정답</th>
                  <th className="w-[64px] p-2">배점</th>
                  <th className="p-2">대단원</th>
                  <th className="p-2">소단원</th>
                  <th className="p-2">핵심 개념</th>
                  <th className="p-2">영역</th>
                  <th className="p-2">유형</th>
                  <th className="w-[72px] p-2">난이도</th>
                  <th className="w-[76px] p-2">공식 정답률</th>
                  <th className="p-2">출처</th>
                  {existingDetail?.takers ? <th className="w-[120px] p-2">우리 정답률</th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => {
                  const f = flagged[r.no] ?? [];
                  const stat = existingDetail?.stats.questions.find((x) => x.no === r.no);
                  const needs = r.form !== "essay" && (!r.answer || r.answer_status !== "verified");
                  return (
                    <tr key={idx} className={`border-t border-[#EFEFEF] ${sel.has(r.no) ? "bg-[#FFF9DB]" : f.includes("duplicate") || f.includes("choice") ? "bg-[#FFF3EE]" : ""}`}>
                      <td className="p-1 pl-2">
                        <input type="checkbox" aria-label={`${r.no}번 고르기`} checked={sel.has(r.no)} onChange={() => toggle(r.no)} className="h-4 w-4 accent-black" />
                      </td>
                      <td className="p-1">
                        <input className={`${cell} w-12 font-semibold tabular-nums`} inputMode="numeric" value={r.no} aria-label="번호" disabled={locked} onChange={(e) => Number(e.target.value) > 0 && editAt(idx, { no: Number(e.target.value) })} />
                      </td>
                      <td className="p-1">
                        <select className={cell} value={r.form} aria-label={`${r.no}번 형식`} disabled={locked} onChange={(e) => editAt(idx, { form: e.target.value as ImportRow["form"] })}>
                          {FORMS.map((x) => (
                            <option key={x.key} value={x.key}>
                              {x.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-1">
                        {r.form === "essay" ? (
                          <span className="px-[6px] text-[13px] text-[#5C5C5C]">직접 채점</span>
                        ) : (
                          <div className="flex items-center gap-1">
                            <input
                              className={`${cell} tabular-nums ${needs ? "border-[#E8B4A5] bg-[#FFF6F2]" : ""}`}
                              value={r.answer}
                              aria-label={`${r.no}번 정답`}
                              disabled={locked}
                              onChange={(e) => setAnswerAt(idx, e.target.value)}
                            />
                            {r.answer && r.answer_status !== "verified" ? (
                              <button type="button" onClick={() => editAt(idx, { answer_status: "verified" })} disabled={locked} className="h-8 flex-none rounded-md bg-[#FFE9DC] px-[6px] text-[12px] font-semibold text-[#8A3B00]" title="AI가 읽은 정답이에요. 맞으면 눌러서 확인">
                                확인
                              </button>
                            ) : null}
                          </div>
                        )}
                      </td>
                      <td className="p-1">
                        <input
                          className={`${cell} tabular-nums`}
                          inputMode="numeric"
                          value={r.points ?? ""}
                          placeholder="–"
                          aria-label={`${r.no}번 배점`}
                          disabled={locked}
                          onChange={(e) => editAt(idx, { points: e.target.value ? Number(e.target.value.replace(/\D/g, "")) || null : null })}
                        />
                      </td>
                      {(["big_unit", "unit", "concept"] as const).map((k) => (
                        <td key={k} className="p-1">
                          <input className={cell} value={r[k] ?? ""} aria-label={`${r.no}번 ${k}`} disabled={locked} onChange={(e) => editAt(idx, { [k]: e.target.value || null })} />
                        </td>
                      ))}
                      <td className="p-1"><input className={cell} value={r.area ?? ""} aria-label={`${r.no}번 영역`} disabled={locked} onChange={(e) => editAt(idx, { area: e.target.value || null })} /></td>
                      <td className="p-1"><input className={cell} value={r.qtype ?? ""} aria-label={`${r.no}번 유형`} disabled={locked} onChange={(e) => editAt(idx, { qtype: e.target.value || null })} /></td>
                      <td className="p-1">
                        <select className={cell} value={r.difficulty ?? ""} aria-label={`${r.no}번 난이도`} disabled={locked} onChange={(e) => editAt(idx, { difficulty: e.target.value || null })}>
                          {LEVELS.map((l) => (
                            <option key={l} value={l}>
                              {l || "–"}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-1"><input className={cell} inputMode="numeric" value={r.public_rate ?? ""} aria-label={`${r.no}번 공식 정답률`} disabled={locked} onChange={(e) => { const v = e.target.value.replace(/\D/g, ""); editAt(idx, { public_rate: v ? Math.min(100, Number(v)) : null }); }} /></td>
                      <td className="p-1">
                        <input className={cell} value={r.source_note ?? ""} aria-label={`${r.no}번 출처`} disabled={locked} onChange={(e) => editAt(idx, { source_note: e.target.value || null })} />
                      </td>
                      {existingDetail?.takers ? <td className="p-2 text-[13px]">{stat?.own_rate != null ? `${stat.own_rate}% (${stat.own_n}명)` : "답안 없음"}</td> : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!rows.length ? <p className="m-0 p-6 text-center text-[15px] text-[#4A4A4A]">{analyzing ? "분석하는 중이에요." : "문항이 없어요. 문항 수를 넣거나 정답을 붙여 넣어 주세요."}</p> : null}
          </div>

          {error ? (
            <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
              {error}
            </p>
          ) : notice ? (
            <p className="m-0 text-[15px] text-[#1E8E4E]" aria-live="polite">
              {notice}
            </p>
          ) : dirty ? (
            <p className="m-0 text-[14px] text-[#4A4A4A]">저장하지 않은 변경이 있어요.</p>
          ) : null}

          {!done ? (
            <div className="flex flex-col gap-3 rounded-2xl border border-[#E0E0E0] p-4">
              <h3 className="m-0 text-[17px] font-bold">{existingExamId !== undefined ? "시험지 편집 완료" : "검토 끝: 시험지로 등록"}</h3>
              {allowAssign ? (
                <label className="flex items-center gap-2 text-[15px]">
                  <input type="checkbox" checked={assignOn} onChange={(e) => setAssignOn(e.target.checked)} className="h-5 w-5 accent-black" />
                  등록하면서 바로 과제로 내기
                </label>
              ) : (
                <p className="m-0 text-[14px] text-[#4A4A4A]">시험지만 등록해요. 과제는 돌아가서 다른 과제와 같이 등록해요.</p>
              )}
              {assignOn ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {draft.scope === "common" ? (
                    <label className="flex flex-col gap-1">
                      <span className="text-[13px] font-semibold">받을 학생</span>
                      <select className={field} value={assignTo} onChange={(e) => setAssignTo(e.target.value ? Number(e.target.value) : "")}>
                        <option value="">고르기</option>
                        {students.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <label className="flex flex-col gap-1">
                    <span className="text-[13px] font-semibold">응시 결과 마감</span>
                    <input type="datetime-local" className={field} value={due} onChange={(e) => setDue(e.target.value)} />
                  </label>
                  <fieldset className="m-0 flex flex-wrap items-center gap-3 border-0 p-0 text-[14px]">
                    <legend className="mb-1 p-0 text-[13px] font-semibold">결과 받기</legend>
                    {(
                      [
                        ["answers", "답안 입력"],
                        ["score", "점수만"],
                        ["files", "사진·PDF"],
                      ] as const
                    ).map(([k, label]) => (
                      <label key={k} className="flex items-center gap-1">
                        <input type="checkbox" className="h-4 w-4 accent-black" checked={modes.includes(k)} onChange={() => setModes((m) => (m.includes(k) ? m.filter((x) => x !== k) : [...m, k]))} />
                        {label}
                      </label>
                    ))}
                  </fieldset>
                  <label className="flex flex-col gap-1">
                    <span className="text-[13px] font-semibold">오답노트</span>
                    <select className={field} value={noteMode} onChange={(e) => setNoteMode(e.target.value as ImportAssign["note_mode"])}>
                      <option value="required">꼭 내기</option>
                      <option value="optional">쓰고 싶으면</option>
                      <option value="none">안 받기</option>
                    </select>
                  </label>
                </div>
              ) : null}
              <p className="m-0 text-[14px] text-[#4A4A4A]">
                {unverified ? `정답 확인이 필요한 ${unverified}문항은 등록 뒤에도 자동 채점에서 빠져요. 시험지에서 언제든 고칠 수 있어요.` : "모든 정답이 확인됐어요."}
                {!allPoints ? " 배점이 없는 문항이 있으면 점수 대신 정답 개수와 정답률로 보여요." : ""}
              </p>
              <button type="button" onClick={finish} disabled={locked || !rows.length || (assignOn && (assignTo === "" || !modes.length))} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
                {existingExamId !== undefined ? "변경 내용 저장" : assignOn ? "시험지 등록하고 과제로 내기" : "시험지 등록"}
              </button>
            </div>
          ) : (
            <p className="m-0 rounded-xl bg-[#E9F6EE] px-4 py-3 text-[15px]">이미 시험지로 등록했어요.</p>
          )}
        </section>
      </div>
    </div>
  );
}

/** Backwards compatible name for callers that open a saved import draft. */
export { MockExamEditor as ImportEditor };
