"use client";

import React, { ClipboardEvent, DragEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { lastHomework, wrapup, type AssignDraft, type AssignRow, type WrapReport, type Wrapup } from "@/lib/v2/api";
import { AssignImport } from "@/components/v2/assign-import";
import { toast } from "@/components/v2/toast";

const LABELS = ["진도: ", "잘한 점: ", "아쉬운 점: ", "숙제\n- ", "다음 수업: ", "메모: "];
const PUBLIC_FIELDS: { key: "topics" | "good" | "fix" | "next_prep"; label: string; hint: string }[] = [
  { key: "topics", label: "오늘 수업", hint: "다룬 내용" },
  { key: "good", label: "잘한 점", hint: "칭찬할 것" },
  { key: "fix", label: "보완할 점", hint: "다음에 신경 쓸 것" },
  { key: "next_prep", label: "다음 수업 준비", hint: "다음 시간까지 할 것" },
];
const PLACEHOLDER = "수업 끝나고 생각나는 대로 쓰세요. 표시를 붙이면 더 정확해요.\n진도: 정적분의 활용 (넓이)\n잘한 점: 그래프부터 그리는 습관\n숙제\n- 올림포스 82~86쪽\n- 패치 05 (첨부)\n다음 수업: 속도와 거리\n메모: 어머님 상담 (선생님만 봐요)";

function hm(iso: string | null) {
  if (!iso) return "";
  const k = new Date(Date.parse(iso) + 9 * 3600_000);
  return `${k.getUTCMonth() + 1}/${k.getUTCDate()}(${"일월화수목금토"[k.getUTCDay()]}) ${String(k.getUTCHours()).padStart(2, "0")}:${String(k.getUTCMinutes()).padStart(2, "0")}`;
}

function kb(size: number) {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(size / 1024))}KB`;
}

const store = {
  get: (id: number): string | null => {
    try {
      return window.localStorage.getItem(`aimon.wrapup.${id}`);
    } catch {
      return null;
    }
  },
  set: (id: number, v: string) => {
    try {
      if (v) window.localStorage.setItem(`aimon.wrapup.${id}`, v);
      else window.localStorage.removeItem(`aimon.wrapup.${id}`);
    } catch {
      /* no storage: the server copy still has it */
    }
  },
};

function Grow({
  value,
  onChange,
  placeholder,
  label,
  rows = 2,
  className = "",
  id,
  inputRef,
  onKeyDown,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label: string;
  rows?: number;
  className?: string;
  id?: string;
  inputRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const ref = inputRef ?? own;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      id={id}
      onKeyDown={onKeyDown}
      aria-label={label}
      rows={rows}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className={`w-full resize-none rounded-[10px] border border-[#DEDAD0] bg-white px-3 py-2 text-[15px] leading-[1.6] outline-none focus:border-black ${className}`}
    />
  );
}

/**
 * 수업 마무리: 쓰고 → 나누고 → 한 번에 보내기. 리포트(공개)와 비공개 메모, 숙제를 같은 화면에서.
 * The text autosaves while typing; files upload the moment they are attached.
 */
export function LessonWrapup({ lessonId, onDone, onDirty }: { lessonId: number; onDone?: () => void; onDirty?: (dirty: boolean) => void }) {
  const [w, setW] = useState<Wrapup | null>(null);
  const [text, setText] = useState("");
  const [report, setReport] = useState<WrapReport | null>(null);
  const [rows, setRows] = useState<AssignRow[]>([]);
  const [commonDue, setCommonDue] = useState<string | null>(null);
  const [draftReady, setDraftReady] = useState(true);
  const [publish, setPublish] = useState(true);
  const [saved, setSaved] = useState<"saved" | "saving" | "local" | "">("");
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState<"" | "analyze" | "refine" | "publish">("");
  const [error, setError] = useState("");
  const [refineText, setRefineText] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [showContext, setShowContext] = useState(false);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const loaded = useRef(false);
  const textTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const absorb = useCallback((x: Wrapup, keepText = true) => {
    setW(x);
    setReport(x.report);
    if (!keepText) setText(x.raw_text);
  }, []);

  useEffect(() => {
    let live = true;
    wrapup
      .get(lessonId)
      .then((x) => {
        if (!live) return;
        absorb(x, false);
        setPublish(x.status === "saved" ? false : true);
        // typed on this computer but never reached the server (offline, closed tab): bring it back
        const local = store.get(lessonId);
        if (local && local !== x.raw_text && local.length > (x.raw_text || "").length) {
          setText(local);
          setSaved("local");
          toast("저장 안 된 글을 되살렸어요.");
        }
        loaded.current = true;
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : "불러오지 못했어요."));
    return () => {
      live = false;
    };
  }, [lessonId, absorb]);

  // 원문 자동 저장: this computer at once, the server a moment later
  useEffect(() => {
    if (!loaded.current) return;
    store.set(lessonId, text);
    onDirty?.(true);
    setSaved("saving");
    if (textTimer.current) clearTimeout(textTimer.current);
    textTimer.current = setTimeout(() => {
      wrapup
        .save(lessonId, { raw_text: text })
        .then(() => {
          setSaved("saved");
          onDirty?.(false);
        })
        .catch(() => setSaved("local"));
    }, 900);
  }, [text, lessonId, onDirty]);

  const editReport = (patch: Partial<WrapReport>) => {
    if (!report) return;
    const next = { ...report, ...patch };
    setReport(next);
    if (repTimer.current) clearTimeout(repTimer.current);
    repTimer.current = setTimeout(() => wrapup.save(lessonId, { report: next }).catch(() => undefined), 900);
  };

  const addFiles = async (list: File[]) => {
    const ok = list.filter((f) => f.type === "application/pdf" || f.type.startsWith("image/") || f.name.toLowerCase().endsWith(".pdf"));
    if (!ok.length) return toast("PDF나 사진만 붙일 수 있어요.", { tone: "error" });
    setUploading((n) => n + ok.length);
    try {
      absorb(await wrapup.addFiles(lessonId, ok));
    } catch (e) {
      toast(e instanceof Error ? e.message : "파일을 올리지 못했어요.", { tone: "error" });
    } finally {
      setUploading((n) => Math.max(0, n - ok.length));
    }
  };
  const removeFile = async (fid: number) => {
    try {
      absorb(await wrapup.removeFile(lessonId, fid));
    } catch (e) {
      toast(e instanceof Error ? e.message : "빼지 못했어요.", { tone: "error" });
    }
  };
  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    addFiles(Array.from(e.dataTransfer.files));
  };
  const insert = (label: string) => {
    const el = area.current;
    const pos = el ? el.selectionStart : text.length;
    const before = text.slice(0, pos);
    const add = (before && !before.endsWith("\n") ? "\n" : "") + label;
    setText(before + add + text.slice(pos));
    requestAnimationFrame(() => {
      el?.focus();
      const at = (before + add).length;
      el?.setSelectionRange(at, at);
    });
  };

  const analyze = async () => {
    if (!text.trim() && !(w?.draft?.files.length ?? 0)) {
      area.current?.focus();
      return;
    }
    setBusy("analyze");
    setError("");
    try {
      const x = await wrapup.analyze(lessonId, text);
      absorb(x);
      setSaved("saved");
      if (x.draft) setDraftReady(x.draft.status !== "analyzing");
    } catch (e) {
      setError(`${e instanceof Error ? e.message : "나누지 못했어요."} 쓴 글과 파일은 그대로 있어요.`);
    } finally {
      setBusy("");
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      analyze();
    }
  };

  const refine = async () => {
    if (!report || !refineText.trim()) return;
    setBusy("refine");
    setError("");
    try {
      const r = await wrapup.refine(lessonId, refineText, report);
      setReport(r.report);
      if (r.publish !== null) setPublish(r.publish);
      if (r.due_at) {
        setRows((rs) => rs.map((x) => ({ ...x, due_at: r.due_at, touched: true })));
        setCommonDue(r.due_at);
      }
      setRefineText("");
      toast(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "고치지 못했어요.");
    } finally {
      setBusy("");
    }
  };

  const newRows = rows.filter((r) => r.include);
  const linkIds = Array.from(new Set(rows.filter((r) => r.duplicate_of && !r.include).map((r) => r.duplicate_of!.id)));
  const draftDone = w?.draft?.status === "done";

  const send = async () => {
    if (!report) return;
    setBusy("publish");
    setError("");
    try {
      const r = await wrapup.publish(lessonId, {
        report,
        publish,
        items: draftDone ? [] : rows.map((x) => (commonDue && !x.due_at ? { ...x, due_at: commonDue } : x)),
        common_due_at: commonDue,
        link_ids: linkIds,
      });
      if (r.created_ids.length) lastHomework.set(r.created_ids);
      store.set(lessonId, "");
      onDirty?.(false);
      setDone(r.message);
      toast(r.message);
      onDone?.();
      absorb(await wrapup.get(lessonId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "보내지 못했어요. 쓴 내용은 그대로 있어요.");
    } finally {
      setBusy("");
    }
  };

  if (!w || !report)
    return error ? (
      <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
        {error}
      </p>
    ) : (
      <p className="m-0 text-[15px] text-[#5C5C5C]">불러오는 중</p>
    );

  const files = w.draft?.files ?? [];
  const reviewed = w.status !== "draft" || PUBLIC_FIELDS.some((f) => report[f.key]) || !!report.private_memo;
  const lastHw = w.homework.filter((h) => h.from_last_lesson);
  const otherHw = w.homework.filter((h) => !h.from_last_lesson && !h.this_lesson);

  return (
    <div className="flex flex-col gap-4 pb-28" onPaste={onPaste} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      {/* 알아서 불러온 것: 지난 수업, 남은 숙제, 다음 수업 */}
      <section aria-label="지난 수업과 숙제" className="rounded-2xl border border-[#E6E2D6] bg-[#FBFAF6] px-4 py-3">
        <button type="button" onClick={() => setShowContext((v) => !v)} aria-expanded={showContext} className="flex w-full items-center justify-between gap-2 text-left">
          <span className="min-w-0 text-[14px] leading-[1.5] text-[#3D3A33]">
            {w.prev ? (
              <>
                지난 수업 {w.prev.date} <b className="font-semibold">{w.prev.title}</b>
                {w.prev.next_prep ? <> · 하기로 한 것: {w.prev.next_prep}</> : null}
              </>
            ) : (
              "첫 수업 기록이에요"
            )}
            {lastHw.length ? <> · 지난 숙제 {lastHw.length}개</> : null}
            {w.next_lesson_at ? <> · 다음 수업 {hm(w.next_lesson_at)}</> : null}
          </span>
          <span aria-hidden="true" className="flex-none text-[12px] text-[#8C8778]">
            {showContext ? "접기" : "자세히"}
          </span>
        </button>
        {showContext ? (
          <div className="mt-3 flex flex-col gap-2 text-[14px]">
            {w.prev?.topics ? <p className="m-0 text-[#4A4A4A]">지난 진도: {w.prev.topics}</p> : null}
            {w.prev?.fix ? <p className="m-0 text-[#4A4A4A]">지난번 보완할 점: {w.prev.fix}</p> : null}
            {[...lastHw, ...otherHw].length ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {[...lastHw, ...otherHw].slice(0, 8).map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">
                      {h.from_last_lesson ? <span className="mr-1 rounded bg-[#EDEAE0] px-[6px] text-[12px]">지난 수업</span> : null}
                      {h.title}
                    </span>
                    <span className="flex-none text-[12px] text-[#6E6B62]">
                      {h.status === "submitted" ? "제출함" : h.status === "resubmit" ? "다시 내기" : "안 냄"} · {hm(h.due_at)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[#6E6B62]">남은 숙제가 없어요.</p>
            )}
          </div>
        ) : null}
      </section>

      {/* 쓰기 */}
      <section aria-label="수업 메모" className="v2-composer-box relative flex flex-col rounded-2xl border border-black bg-white">
        <span className="pointer-events-none absolute right-3 top-2 text-[11px] text-[#8C8778]" aria-live="polite">
          {saved === "saving" ? "저장 중" : saved === "saved" ? "저장됨" : saved === "local" ? "이 기기에 저장됨" : ""}
        </span>
        <label htmlFor="wrap-text" className="sr-only">
          수업 메모
        </label>
        <Grow id="wrap-text" inputRef={area} onKeyDown={onKey} label="수업 메모" value={text} onChange={setText} placeholder={PLACEHOLDER} rows={6} className="border-0 px-4 pt-3 text-[16px]" />
        {files.length || uploading ? (
          <ul className="m-0 flex list-none flex-wrap gap-2 px-3 pb-1" aria-label="붙인 파일">
            {files.map((f) => (
              <li key={f.id} className="flex h-9 max-w-full items-center gap-2 rounded-full bg-[#F3F1EA] pl-3 pr-1 text-[14px]">
                <span aria-hidden="true">{f.content_type.startsWith("image/") ? "🖼" : "📄"}</span>
                <span className="min-w-0 max-w-[200px] truncate">{f.file_name}</span>
                <span className="text-[12px] text-[#6E6B62]">{kb(f.size)}</span>
                <button type="button" aria-label={`${f.file_name} 빼기`} onClick={() => removeFile(f.id)} disabled={draftDone} className="h-7 w-7 rounded-full text-[16px] hover:bg-[#E6E2D6] disabled:opacity-30">
                  ×
                </button>
              </li>
            ))}
            {uploading ? <li className="flex h-9 items-center px-2 text-[13px] text-[#6E6B62]">올리는 중…</li> : null}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-1 border-t border-[#EEEBE3] px-2 py-2">
          <button type="button" onClick={() => picker.current?.click()} className="flex h-9 items-center gap-1 rounded-[10px] px-2 text-[14px] hover:bg-[#F3F1EA]">
            <span aria-hidden="true">📎</span> 파일
          </button>
          <input ref={picker} type="file" multiple accept="application/pdf,image/*" className="sr-only" onChange={(e) => addFiles(Array.from(e.target.files ?? []))} />
          <div className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
            {LABELS.map((l) => (
              <button key={l} type="button" onClick={() => insert(l)} className="h-8 flex-none rounded-full border border-[#E2DFD6] px-[10px] text-[13px] text-[#5E5B52] hover:border-[#BDB9AE]">
                {l.replace(/[:\n -]+$/, "")}
              </button>
            ))}
          </div>
          <button type="button" onClick={analyze} disabled={busy !== "" || (!text.trim() && !files.length)} className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white disabled:opacity-40">
            {busy === "analyze" ? "나누는 중" : reviewed ? "다시 나누기" : "나누기"}
          </button>
        </div>
      </section>

      {error ? (
        <p className="m-0 rounded-xl bg-[#FFF2E8] px-4 py-3 text-[15px] text-[#7A3A00]" role="alert">
          {error}
        </p>
      ) : null}
      {w.notes.map((n) => (
        <p key={n} className="m-0 text-[14px] text-[#8A5200]">
          {n}
        </p>
      ))}

      {reviewed ? (
        <>
          {/* 공개 리포트 */}
          <section aria-label="학생·학부모에게 보낼 리포트" className="flex flex-col gap-3 rounded-2xl border border-[#E0E0E0] bg-white p-4">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="m-0 text-[16px] font-bold">학생·학부모에게 보낼 리포트</h3>
              {w.published ? <span className="text-[12px] text-[#1E8E4E]">보낸 적 있음</span> : null}
            </div>
            {PUBLIC_FIELDS.map((f) => (
              <label key={f.key} className="flex flex-col gap-1">
                <span className="flex items-center gap-2 text-[13px] font-semibold text-[#3D3A33]">
                  {f.label}
                  {report.sources[f.key] === "ai" ? <span className="rounded bg-[#EEF4FF] px-[6px] text-[11px] font-medium text-[#2B4C8C]">AI 정리</span> : null}
                </span>
                <Grow label={f.label} value={report[f.key]} onChange={(v) => editReport({ [f.key]: v } as Partial<WrapReport>)} placeholder={f.hint} />
              </label>
            ))}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="text-[13px] font-semibold text-[#3D3A33]">이해도</span>
              <div className="flex gap-1" role="radiogroup" aria-label="이해도">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} type="button" role="radio" aria-checked={report.understanding === n} onClick={() => editReport({ understanding: report.understanding === n ? null : n })}
                    className={`h-9 w-9 rounded-full text-[14px] ${report.understanding === n ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`}>
                    {n}
                  </button>
                ))}
              </div>
              <label className="flex min-w-[180px] flex-1 items-center gap-2">
                <span className="flex-none text-[13px] font-semibold text-[#3D3A33]">틀린 문항</span>
                <input
                  value={report.wrong_items.join(", ")}
                  onChange={(e) => editReport({ wrong_items: e.target.value.split(/[,\s]+/).filter(Boolean) })}
                  placeholder="12, 14"
                  inputMode="numeric"
                  className="h-9 min-w-0 flex-1 rounded-[10px] border border-[#DEDAD0] px-3 text-[14px] outline-none focus:border-black"
                />
              </label>
            </div>
          </section>

          {/* 비공개 메모 */}
          <section aria-label="비공개 메모" className="flex flex-col gap-2 rounded-2xl border border-dashed border-[#BDB9AE] bg-[#F6F5F1] p-4">
            <h3 className="m-0 flex items-center gap-2 text-[15px] font-bold">
              <span aria-hidden="true">🔒</span> 비공개 메모 <span className="text-[12px] font-normal text-[#6E6B62]">선생님만 봐요. 학생·학부모 화면에 나가지 않아요.</span>
            </h3>
            <Grow label="비공개 메모" value={report.private_memo} onChange={(v) => editReport({ private_memo: v })} placeholder="상담, 가정 이야기, 다음에 챙길 것" className="bg-[#FDFCFA]" />
          </section>

          {/* 숙제 */}
          {w.draft ? (
            draftDone ? (
              <p className="m-0 rounded-xl bg-[#F0F7F1] px-4 py-3 text-[14px] text-[#1E5E33]">이 수업의 숙제는 이미 냈어요. 리포트만 다시 저장돼요.</p>
            ) : (
              <section aria-label="숙제" className="rounded-2xl border border-[#E0E0E0] bg-white p-4">
                <AssignImport
                  key={w.draft.id + ":" + (w.draft.status === "analyzing" ? "a" : "r")}
                  initial={w.draft}
                  embedded
                  studentId={w.lesson.student_id}
                  students={[{ id: w.lesson.student_id, name: w.lesson.student_name, grade: w.lesson.grade }]}
                  onClose={() => undefined}
                  onDone={() => undefined}
                  onRows={(r, due, d: AssignDraft) => {
                    setRows(r);
                    setCommonDue(due);
                    setDraftReady(d.status !== "analyzing");
                  }}
                />
                {linkIds.length ? <p className="m-0 mt-2 text-[13px] text-[#3E4A38]">이미 있는 과제 {linkIds.length}개는 새로 만들지 않고 이 수업에 연결해요.</p> : null}
              </section>
            )
          ) : null}

          {/* 말로 고치기 */}
          <div className="flex gap-2">
            <label htmlFor="wrap-refine" className="sr-only">
              말로 고치기
            </label>
            <input
              id="wrap-refine"
              value={refineText}
              onChange={(e) => setRefineText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && refine()}
              placeholder="말로 고치기: 잘한 점에 계산 실수 줄었음 추가 · 이해도 4 · 숙제 마감 금요일"
              className="h-11 min-w-0 flex-1 rounded-[10px] border border-[#DADADA] px-3 text-[14px] outline-none focus:border-black"
            />
            <button type="button" onClick={refine} disabled={busy !== "" || !refineText.trim()} className="h-11 flex-none rounded-[10px] border border-[#CFCABB] px-3 text-[14px] disabled:opacity-40">
              {busy === "refine" ? "고치는 중" : "고치기"}
            </button>
          </div>
        </>
      ) : null}

      {done ? <p className="m-0 rounded-xl bg-[#F0F7F1] px-4 py-3 text-[15px] text-[#1E5E33]">{done}</p> : null}

      {/* 한 번에 보내기 */}
      {reviewed ? (
        <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex flex-wrap items-center gap-3 border-t border-[#E6E2D6] bg-white/95 px-5 py-3 backdrop-blur">
          <label className="flex items-center gap-2 text-[14px]">
            <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} className="h-5 w-5 accent-black" />
            학생·학부모에게 공개
          </label>
          <button
            type="button"
            onClick={send}
            disabled={busy !== "" || !draftReady}
            className="ml-auto h-12 min-w-[200px] flex-1 rounded-xl bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-40 sm:flex-none"
          >
            {busy === "publish"
              ? "보내는 중"
              : !draftReady
                ? "숙제 나누는 중"
                : `${publish ? "리포트 보내기" : "리포트 저장"}${!draftDone && newRows.length ? ` + 숙제 ${newRows.length}개` : ""}${linkIds.length ? ` · 연결 ${linkIds.length}` : ""}`}
          </button>
        </div>
      ) : null}
    </div>
  );
}
