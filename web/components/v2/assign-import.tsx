"use client";

import { ClipboardEvent, DragEvent, useCallback, useEffect, useRef, useState } from "react";
import { assignImport, lastHomework, mockImport, type ApiError, type AssignDraft, type AssignRow, type StudentPick } from "@/lib/v2/api";
import { DuePicker, isoToLocal, localToIso } from "@/components/v2/due-picker";
import { toast } from "@/components/v2/toast";
import { MockExamEditor } from "@/components/v2/mock-import/import-editor";

const KINDS: { k: AssignRow["kind"]; label: string }[] = [
  { k: "basic", label: "일반" },
  { k: "FIX", label: "FIX" },
  { k: "PATCH", label: "PATCH" },
  { k: "mock", label: "모의고사" },
];
const MARK: Record<string, string> = { pending: "○", running: "…", done: "✓", skipped: "–", failed: "!" };
const MAX_SIDE = 1600;

/** Shrink a photo before upload: smaller request, fewer tokens, and the re-encode drops EXIF (위치 등). */
async function shrink(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file; // HEIC 등 브라우저가 못 여는 형식은 그대로 보내요
  }
}

let rowSeq = 0;
const blankRow = (): AssignRow => ({
  key: `m${Date.now()}${++rowSeq}`,
  include: true,
  kind: "basic",
  title: "",
  textbook_name: null,
  textbook_id: null,
  textbook_match: null,
  unit: null,
  page_from: null,
  page_to: null,
  problems: null,
  instructions: null,
  priority: null,
  due_at: null,
  due_text: null,
  fix_no: null,
  fix_existing_id: null,
  mock_name: null,
  mock_exam_id: null,
  duplicate_of: null,
  warnings: [],
  source: "manual",
  touched: true,
  files: [],
  related: null,
  line: null,
});

/**
 * 과제 일괄 등록: 텍스트 붙여넣기 / 사진. Analysis never creates homework; the teacher reviews
 * the list next to the original and registers the chosen rows in one go.
 */
export function AssignImport({
  studentId,
  students,
  mode = "text",
  initial = null,
  embedded = false,
  onRows,
  onClose,
  onDone,
}: {
  studentId: number | null;
  students: StudentPick[];
  mode?: "text" | "photo";
  /** a draft the one-box composer already started: open straight on the review */
  initial?: AssignDraft | null;
  /** inside 수업 마무리: no own title/close/등록 — the screen around it registers everything at once */
  embedded?: boolean;
  onRows?: (rows: AssignRow[], commonDueIso: string | null, draft: AssignDraft) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [tab, setTab] = useState<"text" | "photo">(mode);
  const [who, setWho] = useState<number | "">(studentId ?? "");
  const [text, setText] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [useAi, setUseAi] = useState(true);
  const [draft, setDraft] = useState<AssignDraft | null>(null);
  const [rows, setRows] = useState<AssignRow[]>([]);
  const [commonDue, setCommonDue] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState<number | null>(null);
  // 시험지 가져오기 opened from a 모의고사 row: { row key, mock import id }
  const [making, setMaking] = useState<{ key: string; importId: number } | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => setTab(mode), [mode]);
  useEffect(() => {
    if (onRows && draft && draft.status !== "analyzing") onRows(rows, commonDue ? localToIso(commonDue) : null, draft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, commonDue, draft]);
  useEffect(() => {
    if (!initial) return;
    setDraft(initial);
    if (initial.status === "analyzing") timer.current = setTimeout(() => poll(initial.id), 600);
    else setRows(initial.items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial?.id]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const poll = useCallback(async (id: number) => {
    try {
      const d = await assignImport.get(id);
      setDraft(d);
      if (d.status === "analyzing") timer.current = setTimeout(() => poll(id), 1000);
      else setRows(d.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : "불러오지 못했어요.");
    }
  }, []);

  const addPhotos = async (list: File[]) => {
    const imgs = list.filter((f) => f.type.startsWith("image/") || f.type === "application/pdf");
    if (!imgs.length) return;
    const small = await Promise.all(imgs.map(shrink));
    setPhotos((p) => [...p, ...small].slice(0, 6));
    setTab("photo");
  };
  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length) {
      e.preventDefault();
      addPhotos(files);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    addPhotos(Array.from(e.dataTransfer.files));
  };

  const analyze = async () => {
    if (who === "") return setError("어느 학생 과제인지 골라 주세요.");
    if (tab === "text" && !text.trim()) return setError("숙제 내용을 붙여 넣어 주세요.");
    if (tab === "photo" && !photos.length) return setError("사진을 올려 주세요.");
    setBusy(true);
    setError("");
    try {
      const d = await assignImport.create(who, tab === "text" ? text : "", tab === "photo" ? photos : [], useAi);
      setDraft(d);
      poll(d.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "분석을 시작하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const edit = (key: string, patch: Partial<AssignRow>) => {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch, touched: true } : r)));
    setErrors((e) => {
      const n = { ...e };
      delete n[key];
      return n;
    });
  };
  const recheck = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const d = await assignImport.save(draft.id, rows);
      setDraft(d);
      setRows(d.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : "다시 맞추지 못했어요.");
    } finally {
      setBusy(false);
    }
  };
  const makeExam = async (r: AssignRow, file?: File) => {
    if (!draft) return;
    setStarting(r.key);
    setError("");
    try {
      const id = file
        ? (await mockImport.create({ scope: "student", student_id: draft.student_id, title: (r.mock_name || r.title).slice(0, 120), use_ai: true }, file, null)).id
        : (await assignImport.save(draft.id, rows), (await assignImport.mockFromRow(draft.id, r.key)).mock_import_id);
      setMaking({ key: r.key, importId: id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "시험지를 만들기 시작하지 못했어요.");
    } finally {
      setStarting(null);
    }
  };
  const examMade = async (key: string, examId: number, title: string) => {
    setMaking(null);
    if (!draft) return;
    const next = rows.map((r) => (r.key === key ? { ...r, kind: "mock" as const, mock_exam_id: examId, touched: true, include: true } : r));
    setRows(next);
    try {
      const d = await assignImport.save(draft.id, next); // brings the new 시험지 into the list and re-checks the row
      setDraft(d);
      setRows(d.items.map((x) => (x.key === key ? { ...x, mock_exam_id: examId, include: true } : x)));
      toast(`"${title}" 시험지를 등록했어요. 이 과제와 같이 등록하면 돼요.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "목록을 다시 맞추지 못했어요.");
    }
  };
  const applyDue = (onlyEmpty: boolean) => {
    if (!commonDue) return;
    setRows((rs) => rs.map((r) => (onlyEmpty && r.due_at ? r : { ...r, due_at: localToIso(commonDue), touched: true })));
  };
  const commit = async () => {
    if (!draft) return;
    setBusy(true);
    setError("");
    setErrors({});
    try {
      const r = await assignImport.commit(draft.id, { items: rows, common_due_at: commonDue ? localToIso(commonDue) : null });
      lastHomework.set(r.created.map((a) => a.id));
      toast(r.message);
      onDone();
    } catch (e) {
      const err = e as ApiError;
      const map = (err.data?.errors ?? {}) as Record<string, string>;
      setErrors(map);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const chosen = rows.filter((r) => r.include);
  const missingDue = chosen.filter((r) => !r.due_at).length;
  const field = "h-10 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[14px] outline-none focus:border-black";

  /* ---------------- input */
  if (!draft)
    return (
      <section aria-label="과제 한꺼번에 추가" className="flex flex-col gap-4 rounded-2xl border border-[#E0E0E0] bg-white p-5" onPaste={onPaste}>
        <div className="flex items-start justify-between gap-3">
          <h2 className="m-0 text-[18px] font-bold">과제 한꺼번에 추가</h2>
          <button type="button" onClick={onClose} aria-label="닫기" className="-mr-2 -mt-1 flex h-10 w-10 items-center justify-center rounded-full text-[22px] hover:bg-[#F2F2F2]">
            ×
          </button>
        </div>
        {studentId === null ? (
          <label className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">학생</span>
            <select className={field} value={who} onChange={(e) => setWho(e.target.value ? Number(e.target.value) : "")}>
              <option value="">고르기</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div role="tablist" className="flex gap-1 border-b border-[#E6E6E6]">
          {(
            [
              ["text", "텍스트 붙여넣기"],
              ["photo", "사진으로"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`h-11 px-3 text-[15px] ${tab === k ? "font-bold shadow-[inset_0_-2px_0_#000]" : "text-[#4A4A4A]"}`}>
              {label}
            </button>
          ))}
        </div>
        {tab === "text" ? (
          <label className="flex flex-col gap-2">
            <span className="text-[14px] text-[#4A4A4A]">카톡 숙제 공지, 메모, 체크리스트를 그대로 붙여 넣으세요. 줄마다 하나씩이면 AI 없이 바로 읽어요.</span>
            <textarea
              rows={8}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={"1. 쎈 미적분 p.40~48 (풀이 과정까지) 금요일까지\n2. 수특 수1 42-51쪽 12~30번\n3. FIX 3 다시 풀기 ★"}
              className="rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.6] outline-none focus:border-black"
            />
          </label>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="m-0 rounded-xl bg-[#FFF8E1] px-4 py-3 text-[14px] leading-[1.6] text-[#5E4A00]">
              사진에 학생 이름·전화번호·얼굴이 보이면 가리고 올려 주세요. 사진은 줄여서 보내고 위치 정보는 지워요. 학생 이름과 연락처는 AI에 따로 보내지 않아요.
            </p>
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={onDrop}
              className="flex min-h-[140px] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#CFCAB9] bg-[#FBFAF6] p-4 text-center text-[14px] text-[#5E5B52]"
            >
              <span>사진을 끌어다 놓거나, 복사한 사진을 붙여 넣거나(⌘V)</span>
              <label className="flex h-11 cursor-pointer items-center rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
                사진 고르기
                <input type="file" accept="image/*,application/pdf" multiple className="sr-only" onChange={(e) => addPhotos(Array.from(e.target.files ?? []))} />
              </label>
              <span className="text-[12px]">최대 6장. 숙제 체크리스트, 스크린샷, 손글씨 모두 돼요.</span>
            </div>
            {photos.length ? (
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {photos.map((f, i) => (
                  <li key={i} className="relative">
                    {f.type.startsWith("image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={URL.createObjectURL(f)} alt={f.name} className="h-24 w-24 rounded-lg border border-[#E0E0E0] object-cover" />
                    ) : (
                      <span className="flex h-24 w-24 items-center justify-center rounded-lg border border-[#E0E0E0] text-[12px]">PDF</span>
                    )}
                    <button type="button" aria-label={`${f.name} 빼기`} onClick={() => setPhotos((p) => p.filter((_, j) => j !== i))} className="absolute -right-2 -top-2 h-7 w-7 rounded-full bg-black text-[14px] text-white">
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} className="h-4 w-4 accent-black" />
          목록이 아니면 AI로 읽기 (끄면 직접 입력)
        </label>
        {error ? (
          <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="h-11 rounded-[10px] border border-[#DADADA] px-4 text-[15px]">
            닫기
          </button>
          <button type="button" onClick={analyze} disabled={busy} className="h-11 rounded-[10px] bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-50">
            {busy ? "올리는 중" : "과제 나누기"}
          </button>
        </div>
      </section>
    );

  /* ---------------- review */
  const analyzing = draft.status === "analyzing";
  return (
    <section aria-label="과제 검토" className={embedded ? "flex flex-col gap-4" : "flex flex-col gap-4 rounded-2xl border border-[#E0E0E0] bg-white p-4 md:p-5"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className={`m-0 font-bold ${embedded ? "text-[16px]" : "text-[18px]"}`}>{analyzing ? "숙제를 나누는 중" : embedded ? `숙제 ${rows.length}개` : `과제 ${rows.length}개를 찾았어요`}</h2>
          <p className="m-0 text-[13px] text-[#5C5C5C]">
            {embedded ? "아래 버튼을 누르기 전에는 아무것도 만들지 않아요." : "아직 아무것도 만들지 않았어요. 확인하고 고른 것만 등록해요."}
            {draft.usage.runs || draft.usage.cached
              ? ` AI ${draft.usage.runs}회${draft.usage.cached ? `, 캐시 ${draft.usage.cached}회` : ""}, 토큰 ${draft.usage.input_tokens}+${draft.usage.output_tokens}, 약 $${draft.usage.cost_usd.toFixed(4)}`
              : " AI 안 씀."}
          </p>
        </div>
        {embedded ? null : (
          <button type="button" onClick={onClose} aria-label="닫기" className="-mr-1 flex h-10 w-10 items-center justify-center rounded-full text-[22px] hover:bg-[#F2F2F2]">
            ×
          </button>
        )}
      </div>

      {analyzing || draft.stages.some((s) => s.state === "failed") ? (
        <ol className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 rounded-xl bg-[#F6F6F6] px-4 py-3 p-0 text-[14px]" aria-live="polite">
          {draft.stages.map((s) => (
            <li key={s.key} className={s.state === "running" ? "font-semibold" : s.state === "pending" ? "text-[#8A8A8A]" : s.state === "failed" ? "text-[#B33F00]" : ""}>
              {MARK[s.state]} {s.label}
              {s.detail ? <span className="text-[12px] font-normal text-[#5C5C5C]"> ({s.detail})</span> : null}
            </li>
          ))}
        </ol>
      ) : null}
      {draft.error ? <p className="m-0 rounded-xl bg-[#FFF2E8] px-4 py-3 text-[14px] text-[#7A3A00]">{draft.error}</p> : null}
      {draft.notes.map((n, i) => (
        <p key={i} className="m-0 text-[14px] text-[#4A4A4A]">
          {n}
        </p>
      ))}

      {!analyzing ? (
        <div className={`flex min-w-0 flex-col gap-4 ${embedded ? "" : "lg:flex-row"}`}>
          {!embedded && (draft.files.length || draft.source_text) ? (
            <aside aria-label="원본" className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-4 lg:w-[38%] lg:flex-none lg:self-start">
              <span className="text-[13px] font-semibold text-[#5C5C5C]">원본</span>
              {draft.files.map((f) =>
                f.content_type.startsWith("image/") ? (
                  <button key={f.id} type="button" onClick={() => setZoom(f.id)} className="overflow-hidden rounded-xl border border-[#E0E0E0]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={assignImport.fileUrl(draft.id, f.id)} alt={f.file_name} className="max-h-[60vh] w-full object-contain" />
                  </button>
                ) : (
                  <a
                    key={f.id}
                    href={assignImport.fileUrl(draft.id, f.id)}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-h-[44px] items-center gap-2 rounded-xl border border-[#E0E0E0] px-3 text-[14px] hover:bg-[#FAFAFA]"
                  >
                    <span aria-hidden="true">📄</span>
                    <span className="min-w-0 flex-1 truncate">{f.file_name}</span>
                    <span className="flex-none text-[12px] text-[#5C5C5C]">{(f.size / 1024 / 1024).toFixed(1)}MB 열기</span>
                  </a>
                ),
              )}
              {draft.source_text ? <pre className="m-0 max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-xl border border-[#E0E0E0] bg-[#FAFAFA] p-3 text-[13px] leading-[1.6]">{draft.source_text}</pre> : null}
            </aside>
          ) : null}

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-col gap-2 rounded-xl border border-[#E8E5DC] bg-[#FBFAF6] p-3">
              <DuePicker value={commonDue} onChange={setCommonDue} label="공통 마감" nextLessonIso={draft.next_lesson_at} />
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={!commonDue} onClick={() => applyDue(true)} className="h-9 rounded-[10px] border border-[#CFCFCF] bg-white px-3 text-[13px] disabled:opacity-40">
                  마감 없는 과제에 넣기
                </button>
                <button type="button" disabled={!commonDue} onClick={() => applyDue(false)} className="h-9 rounded-[10px] border border-[#CFCFCF] bg-white px-3 text-[13px] disabled:opacity-40">
                  모두 이 마감으로
                </button>
              </div>
            </div>

            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {rows.map((r) => {
                const err = errors[r.key];
                return (
                  <li key={r.key} className={`flex flex-col gap-2 rounded-xl border p-3 ${err ? "border-[#E8A08A] bg-[#FFF6F2]" : r.include ? "border-[#E0E0E0]" : "border-dashed border-[#D6D6D6] opacity-70"}`}>
                    <div className="flex items-center gap-2">
                      <input type="checkbox" aria-label="등록할지" checked={r.include} onChange={(e) => edit(r.key, { include: e.target.checked })} className="h-5 w-5 flex-none accent-black" />
                      <select aria-label="종류" value={r.kind} onChange={(e) => edit(r.key, { kind: e.target.value as AssignRow["kind"] })} className="h-10 flex-none rounded-[10px] border border-[#DADADA] bg-white px-2 text-[14px]">
                        {KINDS.map((k) => (
                          <option key={k.k} value={k.k}>
                            {k.label}
                          </option>
                        ))}
                      </select>
                      <input aria-label="과제 이름" value={r.title} onChange={(e) => edit(r.key, { title: e.target.value })} placeholder="과제 이름" className={`${field} font-semibold ${!r.title.trim() ? "border-[#E8A08A]" : ""}`} />
                      <button
                        type="button"
                        aria-pressed={r.priority === "high"}
                        title="중요"
                        onClick={() => edit(r.key, { priority: r.priority === "high" ? null : "high" })}
                        className={`h-10 w-10 flex-none rounded-[10px] text-[16px] ${r.priority === "high" ? "bg-[#FFE45C]" : "border border-[#DADADA] text-[#BDB9AE]"}`}
                      >
                        ★
                      </button>
                    </div>
                    {r.kind === "mock" ? (
                      <div className="flex flex-col gap-2">
                        {draft.exams.length ? (
                          <select aria-label="모의고사" value={r.mock_exam_id ?? ""} onChange={(e) => edit(r.key, { mock_exam_id: e.target.value ? Number(e.target.value) : null })} className={field}>
                            <option value="">등록된 시험지 고르기 또는 나중에 연결</option>
                            {draft.exams.map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <p className="m-0 text-[13px] text-[#5C5C5C]">등록된 시험지가 없어요. 모의고사 숙제를 먼저 내고 나중에 연결할 수 있어요.</p>
                        )}
                        {!r.mock_exam_id ? (
                          <div className="flex flex-col gap-2 rounded-[10px] border border-dashed border-[#C9C4B5] bg-[#FBFAF6] p-3">
                            <span className="text-[13px] text-[#4A4A4A]">지금 시험지를 등록하거나, 모의고사 숙제를 먼저 낸 뒤 나중에 연결할 수 있어요.</span>
                            <div className="flex flex-wrap gap-2">
                              {r.files.some((fid) => draft.files.find((f) => f.id === fid)?.content_type === "application/pdf") ? (
                                <button type="button" disabled={starting === r.key} onClick={() => makeExam(r)} className="h-9 rounded-[10px] bg-black px-3 text-[13px] font-semibold text-white disabled:opacity-50">
                                  {starting === r.key ? "여는 중" : "붙인 PDF로 시험지 만들기"}
                                </button>
                              ) : null}
                              <label className="flex h-9 cursor-pointer items-center rounded-[10px] border border-[#CFCABB] bg-white px-3 text-[13px]">
                                PDF 올려서 시험지 만들기
                                <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => e.target.files?.[0] && makeExam(r, e.target.files[0])} />
                              </label>
                              <button type="button" onClick={() => edit(r.key, { mock_exam_id: null, include: true })} className="h-9 rounded-[10px] border border-[#CFCABB] bg-white px-3 text-[13px] font-semibold">
                                모의고사로 먼저 내기
                              </button>
                              <button type="button" onClick={() => edit(r.key, { kind: "basic", mock_exam_id: null })} className="h-9 rounded-[10px] px-3 text-[13px] underline underline-offset-4">
                                시험지 없이 일반 과제로
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="grid grid-cols-[1fr_72px_72px] gap-2 sm:grid-cols-[1fr_72px_72px_120px]">
                        <select
                          aria-label="교재"
                          value={r.textbook_id ?? ""}
                          onChange={(e) => edit(r.key, { textbook_id: e.target.value ? Number(e.target.value) : null, textbook_match: "manual" })}
                          className={`${field} ${r.textbook_match === "fuzzy" ? "border-[#E8B44A]" : ""}`}
                        >
                          <option value="">{r.textbook_name ? `교재 없음 (원문: ${r.textbook_name})` : "교재 없음"}</option>
                          {draft.textbooks.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.role === "main" ? "주 " : "부 "}
                              {b.label}
                            </option>
                          ))}
                        </select>
                        <input aria-label="시작 쪽" inputMode="numeric" placeholder="쪽~" value={r.page_from ?? ""} onChange={(e) => edit(r.key, { page_from: e.target.value ? Number(e.target.value.replace(/\D/g, "")) : null })} className={field} />
                        <input aria-label="끝 쪽" inputMode="numeric" placeholder="~쪽" value={r.page_to ?? ""} onChange={(e) => edit(r.key, { page_to: e.target.value ? Number(e.target.value.replace(/\D/g, "")) : null })} className={field} />
                        <input aria-label="문항" placeholder="문항" value={r.problems ?? ""} onChange={(e) => edit(r.key, { problems: e.target.value || null })} className={`${field} col-span-3 sm:col-span-1`} />
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_220px]">
                      <input aria-label="세부 지시" placeholder="세부 지시 (선택)" value={r.instructions ?? ""} onChange={(e) => edit(r.key, { instructions: e.target.value || null })} className={field} />
                      <input
                        aria-label="마감"
                        type="datetime-local"
                        value={isoToLocal(r.due_at)}
                        onChange={(e) => edit(r.key, { due_at: e.target.value ? localToIso(e.target.value) : null })}
                        className={`${field} ${!r.due_at && !commonDue && r.include ? "border-[#E8A08A]" : ""}`}
                      />
                    </div>
                    {(r.kind === "FIX" || r.kind === "PATCH") && !r.warnings.some((w) => w.includes("번호가 붙어요")) ? (
                      <p className="m-0 text-[12px] text-[#5C5C5C]">등록하면 {r.kind} {String(draft.fix_next[r.kind]).padStart(2, "0")}부터 번호가 붙어요.</p>
                    ) : null}
                    {r.due_text && !r.due_at ? <p className="m-0 text-[12px] text-[#5C5C5C]">원문 마감: {r.due_text}</p> : null}
                    {r.related ? (
                      <p className="m-0 text-[13px] text-[#3E4A38]">
                        지난 과제: <b>{r.related.title}</b>
                        {r.related.due_at ? ` (${isoToLocal(r.related.due_at).slice(5, 10).replace("-", "/")} 마감)` : ""}
                      </p>
                    ) : null}
                    {draft.files.some((f) => f.content_type === "application/pdf") || r.files.length ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {r.files.map((fid) => {
                          const f = draft.files.find((x) => x.id === fid);
                          return f ? (
                            <span key={fid} className="flex h-8 items-center gap-1 rounded-full border border-[#D6D2C4] bg-[#FBFAF6] pl-3 pr-1 text-[13px]">
                              <span aria-hidden="true">📎</span>
                              <span className="max-w-[200px] truncate">{f.file_name}</span>
                              <button type="button" aria-label={`${f.file_name} 빼기`} onClick={() => edit(r.key, { files: r.files.filter((x) => x !== fid) })} className="h-7 w-7 rounded-full text-[15px] hover:bg-[#EDEAE0]">
                                ×
                              </button>
                            </span>
                          ) : null;
                        })}
                        {draft.files.filter((f) => !r.files.includes(f.id) && f.content_type === "application/pdf").length ? (
                          <select
                            aria-label="파일 붙이기"
                            value=""
                            onChange={(e) => e.target.value && edit(r.key, { files: [...r.files, Number(e.target.value)] })}
                            className="h-8 rounded-full border border-dashed border-[#BDB9AE] bg-white px-2 text-[13px]"
                          >
                            <option value="">+ 파일 붙이기</option>
                            {draft.files
                              .filter((f) => !r.files.includes(f.id) && f.content_type === "application/pdf")
                              .map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.file_name}
                                </option>
                              ))}
                          </select>
                        ) : null}
                      </div>
                    ) : null}
                    {err ? <p className="m-0 text-[13px] font-semibold text-[#B33F00]">{err}</p> : null}
                    {r.warnings.filter((w) => !((r.due_at || commonDue) && w.startsWith("마감")) && !(r.mock_exam_id && w.startsWith("등록된 모의고사"))).length ? (
                      <ul className="m-0 list-disc pl-5 text-[13px] text-[#8A5200]">
                        {r.warnings.filter((w) => !((r.due_at || commonDue) && w.startsWith("마감")) && !(r.mock_exam_id && w.startsWith("등록된 모의고사"))).map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setRows((rs) => [...rs, blankRow()])} className="h-10 rounded-[10px] border border-[#CFCFCF] px-3 text-[14px]">
                과제 한 줄 더
              </button>
              <button type="button" onClick={recheck} disabled={busy} className="h-10 rounded-[10px] border border-[#CFCFCF] px-3 text-[14px] disabled:opacity-50">
                교재·중복 다시 확인
              </button>
            </div>

            {error ? (
              <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
                {error}
              </p>
            ) : null}
            {embedded ? null : (
            <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-2 border-t border-[#E6E2D6] bg-white/95 px-1 py-3 backdrop-blur">
              <span className="text-[14px] text-[#4A4A4A]">
                {chosen.length}개 고름{missingDue && !commonDue ? `, 마감 없는 ${missingDue}개` : ""}
              </span>
              <button type="button" onClick={commit} disabled={busy || !chosen.length} className="h-12 rounded-xl bg-black px-6 text-[15px] font-semibold text-white disabled:opacity-50">
                {busy ? "등록하는 중" : `${chosen.length}개 등록`}
              </button>
            </div>
            )}
          </div>
        </div>
      ) : null}

      {making ? (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-[#FAFAF7] p-4 md:p-8">
          <div className="mx-auto max-w-[1280px]">
            <MockExamEditor
              importId={making.importId}
              students={students}
              allowAssign={false}
              onBack={() => setMaking(null)}
              onFinished={(res) => examMade(making.key, res.exam.id, res.exam.title)}
            />
          </div>
        </div>
      ) : null}

      {zoom !== null ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={assignImport.fileUrl(draft.id, zoom)} alt="원본 크게 보기" className="max-h-full max-w-full rounded-lg" />
        </div>
      ) : null}
    </section>
  );
}
