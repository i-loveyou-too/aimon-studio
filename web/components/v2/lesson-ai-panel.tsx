"use client";

import { useCallback, useEffect, useState } from "react";
import {
  lessonAi,
  mock,
  v2,
  type AiUsage,
  type AssignmentSuggestion,
  type FixSource,
  type LessonAi,
  type Suggestions,
} from "@/lib/v2/api";
import { PenText } from "@/components/v2/feedback-note";
import type { AssignmentPreset } from "@/components/v2/create-assignment-dialog";

export type FormField = "good" | "fix" | "next_prep" | "private_memo" | "wrong_items";

const FIELD_LABEL: Record<FormField | "topics", string> = {
  topics: "배운 내용",
  good: "잘한 점",
  fix: "고칠 점",
  wrong_items: "틀린 문항",
  next_prep: "다음 수업 준비",
  private_memo: "나만 보는 메모",
};

function won(usd: number): string {
  // A rough figure is enough here; keep the dollar amount next to it.
  const krw = Math.round(usd * 1400);
  return krw < 1 ? `$${usd.toFixed(4)} (1원 미만)` : `$${usd.toFixed(4)} (약 ${krw.toLocaleString()}원)`;
}

/**
 * 원문 메모 → Gemini → suggestions the teacher compares and applies one by one.
 * Nothing here saves feedback or publishes: applying only fills the form below.
 */
export function LessonAiPanel({
  lessonId,
  current,
  topics,
  onApply,
  onTopicsSaved,
  onAssign,
}: {
  lessonId: number;
  current: Record<FormField, string>;
  topics: string;
  onApply: (field: FormField, value: string) => void;
  onTopicsSaved: (topics: string) => void;
  onAssign: (preset: AssignmentPreset) => void;
}) {
  const [info, setInfo] = useState<LessonAi | null>(null);
  const [memo, setMemo] = useState("");
  const [memoSaved, setMemoSaved] = useState("");
  const [images, setImages] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(true);

  const absorb = useCallback((x: LessonAi) => {
    setInfo(x);
    setMemo(x.raw_memo);
    setMemoSaved(x.raw_memo);
    setApplied(x.last_run?.applied ?? {});
  }, []);

  useEffect(() => {
    lessonAi
      .get(lessonId)
      .then(absorb)
      .catch(() => setInfo(null)); // the panel is optional; the feedback form works without it
    lessonAi.usage().then(setUsage).catch(() => setUsage(null));
  }, [lessonId, absorb]);

  const act = async (fn: () => Promise<LessonAi>, done?: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      absorb(await fn());
      if (done) setNotice(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  if (!info) return null;
  const run = info.last_run;
  const sg = run?.suggestions ?? null;
  const memoDirty = memo.trim() !== memoSaved.trim();

  const mark = async (key: string) => {
    setApplied((a) => ({ ...a, [key]: new Date().toISOString() }));
    if (run && run.status !== "error") lessonAi.applied(run.id, [key]).catch(() => undefined);
  };

  const runAi = (force = false) =>
    act(async () => {
      if (memoDirty) await lessonAi.saveMemo(lessonId, memo);
      const r = await lessonAi.run(lessonId, { force, include_note_images: images });
      lessonAi.usage().then(setUsage).catch(() => undefined);
      return r;
    }, undefined);

  const linkIds = info.linked.map((l) => l.id);
  const unlinkedRefs = info.refs.filter((r) => r.attempt_ids.length !== 1 || !linkIds.includes(r.attempt_ids[0]));

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-[#E3E3E3] p-4" aria-labelledby="ai-title">
      <div className="flex items-center justify-between gap-2">
        <h3 id="ai-title" className="m-0 text-[16px] font-bold">
          원문 메모
        </h3>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="h-8 text-[13px] text-[#4A4A4A] underline underline-offset-4">
          {open ? "접기" : "펼치기"}
        </button>
      </div>
      {open ? (
        <>
          <textarea
            rows={5}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            onBlur={() => {
              if (memoDirty) act(() => lessonAi.saveMemo(lessonId, memo), "메모를 저장했어요.");
            }}
            placeholder="생각나는 대로 적어 두세요. 예) 실모 1회 82점 14번 계산 실수, 21번 발상 어려움. 시간 배분 좋아짐. 다음 시간 21, 29번 다시 풀기. FIX 배정."
            className="resize-y rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.6] outline-none focus:border-black"
            aria-describedby="memo-help"
          />
          <p id="memo-help" className="m-0 text-[13px] text-[#5C5C5C]">
            나만 보는 메모예요. 학생과 학부모에게는 안 보여요. 칸을 벗어나면 저장돼요.
          </p>

          <div className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">이 수업에서 다룬 모의고사</span>
            <div className="flex flex-wrap items-center gap-2">
              {info.linked.map((l) => (
                <span key={l.id} className="inline-flex h-9 items-center gap-1 rounded-lg bg-[#F2F2F2] pl-3 pr-1 text-[14px]">
                  {l.exam_title}
                  {l.score !== null ? <span className="text-[#4A4A4A]"> {l.score}점</span> : null}
                  <button
                    type="button"
                    aria-label={`${l.exam_title} 연결 빼기`}
                    disabled={busy}
                    onClick={() => act(() => lessonAi.link(lessonId, linkIds.filter((x) => x !== l.id)))}
                    className="flex h-8 w-8 items-center justify-center text-[#4A4A4A]"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </span>
              ))}
              {info.candidates.length ? (
                <select
                  aria-label="모의고사 연결하기"
                  value=""
                  disabled={busy}
                  onChange={(e) => e.target.value && act(() => lessonAi.link(lessonId, [...linkIds, Number(e.target.value)]))}
                  className="h-9 rounded-lg border border-[#DADADA] bg-white px-2 text-[14px]"
                >
                  <option value="">+ 연결하기</option>
                  {info.candidates.map((cnd) => (
                    <option key={cnd.id} value={cnd.id}>
                      {cnd.exam_title}
                      {cnd.score !== null ? ` (${cnd.score}점)` : ""}
                    </option>
                  ))}
                </select>
              ) : !info.linked.length ? (
                <span className="text-[14px] text-[#5C5C5C]">이 학생의 모의고사가 아직 없어요.</span>
              ) : null}
            </div>
            {unlinkedRefs.map((r) =>
              r.attempt_ids.length === 1 ? (
                <p key={r.text} className="m-0 flex flex-wrap items-center gap-2 text-[14px]">
                  메모에 &lsquo;{r.text}&rsquo;가 있어요.
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => act(() => lessonAi.link(lessonId, [...linkIds, r.attempt_ids[0]]), `${r.text}를 연결했어요.`)}
                    className="h-8 text-[14px] font-semibold underline underline-offset-4"
                  >
                    연결하기
                  </button>
                </p>
              ) : (
                <p key={r.text} className="m-0 text-[14px] text-[#B33F00]">
                  메모의 &lsquo;{r.text}&rsquo;
                  {r.attempt_ids.length === 0 ? "와 맞는 시험을 못 찾았어요. 시험을 먼저 내거나 직접 연결해 주세요." : "가 여러 시험과 맞아요. 위에서 직접 골라 주세요."}
                </p>
              ),
            )}
          </div>

          <div className="flex flex-col gap-2 border-t border-[#EFEFEF] pt-3">
            {info.has_note_images ? (
              <label className="flex items-center gap-2 text-[14px]">
                <input type="checkbox" checked={images} onChange={(e) => setImages(e.target.checked)} className="h-4 w-4 accent-black" />
                손글씨 오답노트 사진도 읽기 (사진 3장까지, 비용이 더 들어요)
              </label>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || !memo.trim() || !info.ai_enabled}
                onClick={() => runAi(false)}
                className="h-11 rounded-xl bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-50"
              >
                {busy ? "정리하는 중" : "AI로 칸 나누기"}
              </button>
              {run && run.status !== "error" ? (
                <button type="button" disabled={busy || !info.ai_enabled} onClick={() => runAi(true)} className="h-11 px-2 text-[14px] underline underline-offset-4 disabled:opacity-50">
                  새로 받기
                </button>
              ) : null}
            </div>
            <p className="m-0 text-[13px] leading-[1.5] text-[#5C5C5C]">
              {info.ai_enabled
                ? "점수와 오답은 등록된 기록에서 가져가고, AI는 문장만 나눠요. 같은 메모와 자료면 저장된 결과를 다시 써서 비용이 안 들어요."
                : "GEMINI_API_KEY가 없어서 AI 정리는 꺼져 있어요. 아래 칸에 직접 쓰는 건 그대로 돼요."}
            </p>
          </div>

          {error ? <p className="m-0 text-[14px] text-[#B33F00]">{error}</p> : null}
          {notice ? <p className="m-0 text-[14px] text-[#1E8E4E]">{notice}</p> : null}

          {run?.status === "error" ? (
            <p className="m-0 rounded-xl bg-[#FFF2E8] px-4 py-3 text-[14px] leading-[1.55]">
              {run.error} 아래 칸에 직접 쓰는 건 그대로 돼요.
            </p>
          ) : null}

          {sg ? (
            <SuggestionList
              sg={sg}
              runStatus={run!.status}
              warnings={run!.warnings}
              current={current}
              topics={topics}
              applied={applied}
              onField={(f, v) => {
                onApply(f, v);
                mark(f);
              }}
              onTopics={async (v) => {
                try {
                  await v2.admin.updateLesson(lessonId, { topics: v });
                  onTopicsSaved(v);
                  mark("topics");
                  setNotice("수업 정보의 배운 내용을 바꿨어요.");
                } catch (e) {
                  setError(e instanceof Error ? e.message : "바꾸지 못했어요.");
                }
              }}
              onExam={async (attemptId, text, key) => {
                try {
                  const d = await mock.attempt(attemptId);
                  const next = d.teacher_note ? `${d.teacher_note}\n${text}` : text;
                  await mock.updateAttempt(attemptId, { version: d.attempt.version, teacher_note: next });
                  mark(key);
                  setNotice(`${d.exam_title} 한마디에 넣었어요. 공개는 모의고사 화면에서 따로 해요.`);
                } catch (e) {
                  setError(e instanceof Error ? e.message : "넣지 못했어요.");
                }
              }}
              onAssignment={(a, key) => {
                const sources: FixSource[] = a.attempt_id
                  ? [{ kind: "mock", attempt_id: a.attempt_id, exam_title: a.exam_title ?? undefined, nos: a.questions }]
                  : [];
                onAssign({ kind: a.series === "NONE" ? "basic" : a.series, name: a.name, description: a.reason, sources });
                mark(key);
              }}
            />
          ) : null}

          {run ? (
            <p className="m-0 text-[12px] leading-[1.5] text-[#6E6E6E]">
              {run.status === "cached"
                ? "이번 결과는 저장된 걸 다시 써서 비용이 들지 않았어요."
                : `이번 호출: 입력 ${run.input_tokens.toLocaleString()} 토큰, 출력 ${(run.output_tokens + run.thinking_tokens).toLocaleString()} 토큰, ${won(run.cost_usd)}${run.latency_ms ? `, ${(run.latency_ms / 1000).toFixed(1)}초` : ""}.`}
              {usage ? ` 최근 30일 ${usage.calls}번 호출, 캐시 ${usage.cached}번, 합계 ${won(usage.cost_usd)}.` : ""}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function SuggestionList({
  sg,
  runStatus,
  warnings,
  current,
  topics,
  applied,
  onField,
  onTopics,
  onExam,
  onAssignment,
}: {
  sg: Suggestions;
  runStatus: string;
  warnings: string[];
  current: Record<FormField, string>;
  topics: string;
  applied: Record<string, string>;
  onField: (f: FormField, v: string) => void;
  onTopics: (v: string) => void;
  onExam: (attemptId: number, text: string, key: string) => void;
  onAssignment: (a: AssignmentSuggestion, key: string) => void;
}) {
  const fields: { key: FormField | "topics"; value: string }[] = [
    { key: "topics" as const, value: sg.topics },
    { key: "good" as const, value: sg.good },
    { key: "fix" as const, value: sg.fix },
    { key: "wrong_items" as const, value: sg.wrong_items.join(", ") },
    { key: "next_prep" as const, value: sg.next_prep },
    { key: "private_memo" as const, value: sg.private_memo },
  ].filter((f) => f.value.trim());

  const nothing = !fields.length && !sg.exams.length && !sg.assignments.length;

  return (
    <div className="flex flex-col gap-3 border-t border-[#EFEFEF] pt-3">
      <div className="flex items-baseline justify-between">
        <h4 className="m-0 text-[15px] font-bold">AI 제안</h4>
        <span className="text-[12px] text-[#6E6E6E]">{runStatus === "cached" ? "저장된 결과" : "새 결과"}, 아직 아무것도 저장 안 됨</span>
      </div>
      {warnings.length ? (
        <ul className="m-0 list-none rounded-xl bg-[#FFF2E8] p-3 text-[13px] leading-[1.55]">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      {nothing ? <p className="m-0 text-[14px] text-[#4A4A4A]">메모에서 나눌 내용을 찾지 못했어요.</p> : null}

      {fields.map((f) => {
        const now = f.key === "topics" ? topics : current[f.key];
        const done = !!applied[f.key];
        const textLike = f.key !== "wrong_items" && f.key !== "topics";
        return (
          <div key={f.key} className="flex flex-col gap-2 rounded-xl border border-[#EBEBEB] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold">{FIELD_LABEL[f.key]}</span>
              {done ? <span className="text-[12px] font-semibold text-[#1E8E4E]">넣음</span> : null}
            </div>
            <div className="grid grid-cols-1 gap-2 text-[14px] leading-[1.55] sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <span className="text-[12px] text-[#6E6E6E]">지금</span>
                <span className={`whitespace-pre-line ${now ? "" : "text-[#9A9A9A]"}`}>{now ? <PenText text={now} /> : "비어 있음"}</span>
              </div>
              <div className="flex flex-col gap-1 rounded-lg bg-[#FFFBEA] p-2">
                <span className="text-[12px] text-[#6E6E6E]">AI 제안</span>
                <span className="whitespace-pre-line">
                  <PenText text={f.value} />
                </span>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => (f.key === "topics" ? onTopics(f.value) : onField(f.key, f.value))}
                className="h-9 rounded-lg bg-black px-3 text-[13px] font-semibold text-white"
              >
                {now ? "이걸로 바꾸기" : "넣기"}
              </button>
              {textLike && now ? (
                <button type="button" onClick={() => onField(f.key as FormField, `${now}\n${f.value}`)} className="h-9 rounded-lg border border-[#CFCFCF] px-3 text-[13px] font-semibold">
                  아래에 덧붙이기
                </button>
              ) : null}
            </div>
          </div>
        );
      })}

      {sg.exams.map((e) => {
        const key = `exam:${e.attempt_id}`;
        return (
          <div key={key} className="flex flex-col gap-2 rounded-xl border border-[#EBEBEB] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold">
                시험별 피드백: {e.exam_title}
                {e.questions.length ? <span className="font-normal text-[#4A4A4A]"> ({e.questions.join(", ")}번)</span> : null}
              </span>
              {applied[key] ? <span className="text-[12px] font-semibold text-[#1E8E4E]">넣음</span> : null}
            </div>
            <p className="m-0 rounded-lg bg-[#FFFBEA] p-2 text-[14px] leading-[1.55]">
              <PenText text={e.feedback} />
            </p>
            {e.flagged ? <p className="m-0 text-[13px] font-semibold text-[#B33F00]">기록에 없는 숫자가 있어요. 넣기 전에 꼭 확인해 주세요.</p> : null}
            <button type="button" onClick={() => onExam(e.attempt_id, e.feedback, key)} className="h-9 self-start rounded-lg border border-[#CFCFCF] px-3 text-[13px] font-semibold">
              이 시험 한마디에 넣기
            </button>
          </div>
        );
      })}

      {sg.assignments.map((a, i) => {
        const key = `assignment:${i}`;
        return (
          <div key={key} className="flex flex-col gap-2 rounded-xl border border-[#EBEBEB] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold">
                과제 제안: {a.series !== "NONE" ? `${a.series} ` : ""}
                {a.name}
              </span>
              {applied[key] ? <span className="text-[12px] font-semibold text-[#1E8E4E]">열어 봄</span> : null}
            </div>
            <p className="m-0 text-[14px] leading-[1.55] text-[#333]">
              {a.reason}
              {a.exam_title ? ` 출처: ${a.exam_title}${a.questions.length ? ` ${a.questions.join(", ")}번` : ""}.` : ""}
            </p>
            <button type="button" onClick={() => onAssignment(a, key)} className="h-9 self-start rounded-lg border border-[#CFCFCF] px-3 text-[13px] font-semibold">
              {a.series === "NONE" ? "과제 내기 창 열기" : `${a.series} 내기 창 열기`}
            </button>
          </div>
        );
      })}
    </div>
  );
}
