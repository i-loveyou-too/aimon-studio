"use client";

import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { assignManage, materials, mock, roster, textbooks, type Assignment, type MockExamRow, type StudentPick, type StudentTextbook } from "@/lib/v2/api";
import { DuePicker, isoToLocal, localToIso } from "@/components/v2/due-picker";
import { toast } from "@/components/v2/toast";
import { ResponsiveDialog } from "@/components/v2/responsive-dialog";

/* ---------------------------------------------------------------- shared sheet */

/** Bottom sheet on phones, centred dialog on larger screens. Esc and the backdrop close it. */
export function Sheet({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <ResponsiveDialog title={title} onClose={onClose} className={`flex min-w-0 flex-col gap-4 ${wide ? "md:!max-w-[720px]" : "md:!max-w-[520px]"}`}>
        <div className="flex items-start justify-between gap-3">
          <h2 className="m-0 text-[20px] font-bold tracking-[-0.02em]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="닫기" className="-mr-2 -mt-1 flex h-10 w-10 flex-none items-center justify-center rounded-full text-[22px] hover:bg-[#F2F2F2]">
            ×
          </button>
        </div>
        {children}
    </ResponsiveDialog>
  );
}

const field = "h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";

/* ---------------------------------------------------------------- ⋯ menu */

export type MenuAction = "edit" | "duplicate" | "hide" | "unhide" | "cancel" | "restore" | "delete";

export function MoreMenu({ a, onPick }: { a: Assignment; onPick: (act: MenuAction) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const items: [MenuAction, string][] = [
    ["edit", "수정"],
    ["duplicate", "복제"],
    a.hidden_at ? ["unhide", "학생에게 다시 보이기"] : ["hide", "학생에게 숨기기"],
    a.cancelled_at ? ["restore", "취소 되돌리기"] : ["cancel", "과제 취소"],
    ["delete", "삭제"],
  ];
  return (
    <div ref={box} className="relative flex-none">
      <button
        type="button"
        aria-label={`${a.title} 더보기`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="flex h-9 w-9 items-center justify-center rounded-lg text-[20px] leading-none text-[#4A4A4A] hover:bg-[#EFEDE6]"
      >
        ⋯
      </button>
      {open ? (
        <ul role="menu" className="absolute right-0 top-10 z-30 m-0 w-[200px] list-none rounded-xl border border-[#E2DFD6] bg-white p-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)]" onClick={(e) => e.stopPropagation()}>
          {items.map(([k, label]) => (
            <li key={k}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onPick(k);
                }}
                className={`flex h-10 w-full items-center rounded-lg px-3 text-left text-[14px] hover:bg-[#F3F1EA] ${k === "delete" ? "text-[#B33F00]" : ""}`}
              >
                {label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* ---------------------------------------------------------------- run one action, with undo */

const UNDO: Partial<Record<MenuAction, MenuAction>> = { hide: "unhide", unhide: "hide", cancel: "restore", restore: "cancel" };

/** Hide/cancel/delete with a 되돌리기 toast. Delete asks first and says whether records stay. */
export async function runAction(a: Assignment, act: MenuAction, done: () => void, reason?: string) {
  try {
    if (act === "delete") {
      const imp = await assignManage.impact(a.id);
      const body = imp.has_records
        ? `"${a.title}"을 삭제할까요? 제출 ${imp.submissions}개와 채점 기록은 지우지 않고 남겨요. 화면에서만 사라져요.`
        : `"${a.title}"을 삭제할까요? 학생 화면에서도 사라져요.`;
      if (!window.confirm(body)) return;
      await assignManage.bulk([a.id], "delete");
      done();
      toast("삭제했어요.", { action: { label: "되돌리기", run: () => assignManage.bulk([a.id], "undelete").then(done) } });
      return;
    }
    if (act === "edit" || act === "duplicate") return;
    const r = await assignManage.bulk([a.id], act as Exclude<MenuAction, "edit" | "duplicate">, act === "cancel" ? { reason } : {});
    done();
    const back = UNDO[act];
    toast(r.message, back ? { action: { label: "되돌리기", run: () => assignManage.bulk([a.id], back as Exclude<MenuAction, "edit" | "duplicate">).then(done) } } : {});
  } catch (e) {
    toast(e instanceof Error ? e.message : "처리하지 못했어요.", { tone: "error" });
  }
}

/* ---------------------------------------------------------------- 수정 */

export function EditAssignmentDialog({ a, onClose, onSaved }: { a: Assignment; onClose: () => void; onSaved: () => void }) {
  const [isMock, setIsMock] = useState(a.kind === "mock");
  const [exams, setExams] = useState<MockExamRow[]>([]);
  const [examId, setExamId] = useState<number | "">("");
  const [title, setTitle] = useState(a.title);
  const [desc, setDesc] = useState(a.description ?? "");
  const [due, setDue] = useState(isoToLocal(a.due_at));
  const [priority, setPriority] = useState<"high" | "normal" | "low">(a.priority ?? "normal");
  const [books, setBooks] = useState<StudentTextbook[]>([]);
  const [bookId, setBookId] = useState<number | "">(a.textbook_id ?? "");
  const r = a.textbook_range;
  const [pFrom, setPFrom] = useState(r?.page_from ? String(r.page_from) : "");
  const [pTo, setPTo] = useState(r?.page_to ? String(r.page_to) : "");
  const [problems, setProblems] = useState(r?.problems ?? "");
  const [files, setFiles] = useState(a.materials ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    textbooks.ofStudent(a.student_id).then(setBooks).catch(() => setBooks([]));
  }, [a.student_id]);

  useEffect(() => {
    if (!(isMock && (a.kind === "basic" || (a.kind === "mock" && !a.mock_ready)))) return;
    Promise.all([mock.exams(), mock.exams(undefined, "student", a.student_id).catch(() => [] as MockExamRow[])])
      .then(([common, own]) => setExams([...own.filter((x) => !x.record_only), ...common]))
      .catch(() => setExams([]));
  }, [a.kind, a.mock_ready, a.student_id, isMock]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError("과제 이름을 넣어 주세요.");
    if (!due) return setError("마감을 골라 주세요.");
    setBusy(true);
    setError("");
    try {
      const rangeChanged =
        bookId !== (a.textbook_id ?? "") || pFrom !== (r?.page_from ? String(r.page_from) : "") || pTo !== (r?.page_to ? String(r.page_to) : "") || problems !== (r?.problems ?? "");
      if (a.kind === "basic" && isMock) {
        if (examId === "") throw new Error("연결할 시험지를 골라 주세요.");
        await mock.convertAssignment(a.id, {
          exam_id: examId,
          title: title.trim(),
          description: desc,
          result_due_at: localToIso(due),
          result_modes: ["answers"],
          note_mode: "none",
          note_scope: "wrong",
          note_items: [],
          note_due_at: null,
          priority,
        });
      } else if (a.kind === "mock" && !a.mock_ready) {
        if (examId === "") throw new Error("연결할 시험지를 골라 주세요.");
        await assignManage.edit(a.id, {
          title: title.trim(),
          description: desc,
          due_at: localToIso(due),
          priority,
        });
        await mock.linkAssignment(a.id, examId);
      } else {
        await assignManage.edit(a.id, {
          title: title.trim(),
          description: desc,
          due_at: localToIso(due),
          priority,
          ...(rangeChanged
            ? {
                textbook:
                  bookId === ""
                    ? { clear: true }
                    : { textbook_id: bookId, page_from: pFrom ? Number(pFrom) : null, page_to: pTo ? Number(pTo) : pFrom ? Number(pFrom) : null, problems: problems.trim() || null, unit: r?.unit ?? null },
              }
            : {}),
        });
      }
      toast("과제를 고쳤어요.");
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const addFiles = async (list: File[]) => {
    if (!list.length) return;
    try {
      const next = await materials.add(a.id, list);
      setFiles(next.materials ?? []);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "올리지 못했어요.");
    }
  };
  const removeFile = async (id: number) => {
    try {
      const next = await materials.remove(a.id, id);
      setFiles(next.materials ?? []);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "빼지 못했어요.");
    }
  };

  return (
    <Sheet title="과제 수정" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-4">
        {a.kind === "basic" ? (
          <div className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">숙제 종류</span>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" aria-pressed={!isMock} onClick={() => setIsMock(false)} className={`h-10 rounded-[10px] text-[14px] ${!isMock ? "bg-black font-semibold text-white" : "border border-[#DADADA]"}`}>일반</button>
              <button type="button" aria-pressed={isMock} onClick={() => setIsMock(true)} className={`h-10 rounded-[10px] text-[14px] ${isMock ? "bg-black font-semibold text-white" : "border border-[#DADADA]"}`}>모의고사</button>
            </div>
            {isMock ? (
              <>
                <select className={field} aria-label="연결할 시험지" value={examId} onChange={(e) => setExamId(e.target.value ? Number(e.target.value) : "")}>
                  <option value="">연결할 시험지 선택</option>
                  {exams.map((exam) => <option key={exam.id} value={exam.id}>{exam.title}</option>)}
                </select>
                {!exams.length ? <p className="m-0 text-[13px] text-[#666]">연결할 시험지가 없어요. 먼저 시험지를 등록해 주세요.</p> : null}
                {a.status === "review" || a.status === "done" || a.submissions.length ? <p className="m-0 text-[13px] text-[#8F3200]">학생 제출 기록이 있는 과제는 모의고사로 바꿀 수 없어요.</p> : null}
              </>
            ) : null}
          </div>
        ) : null}
        {a.kind === "mock" && !a.mock_ready ? (
          <div className="flex flex-col gap-2 rounded-xl bg-[#F5F4EF] p-3">
            <span className="text-[14px] font-semibold">시험지 연결</span>
            <select className={field} aria-label="연결할 시험지" value={examId} onChange={(e) => setExamId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">등록된 시험지 선택</option>
              {exams.map((exam) => <option key={exam.id} value={exam.id}>{exam.title}</option>)}
            </select>
            {!exams.length ? <p className="m-0 text-[13px] text-[#666]">연결할 시험지가 없어요. 먼저 시험지를 등록해 주세요.</p> : null}
          </div>
        ) : null}
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">과제 이름</span>
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {a.kind !== "mock" && !isMock ? (
          <div className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">교재 범위</span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_84px_84px]">
              <select className={field} value={bookId} onChange={(e) => setBookId(e.target.value ? Number(e.target.value) : "")} aria-label="교재">
                <option value="">교재 없음</option>
                {books.map((b) => (
                  <option key={b.textbook.id} value={b.textbook.id}>
                    {b.role === "main" ? "주 " : "부 "}
                    {b.textbook.title}
                  </option>
                ))}
              </select>
              <input className={field} inputMode="numeric" placeholder="쪽부터" aria-label="시작 쪽" value={pFrom} onChange={(e) => setPFrom(e.target.value.replace(/\D/g, ""))} disabled={bookId === ""} />
              <input className={field} inputMode="numeric" placeholder="쪽까지" aria-label="끝 쪽" value={pTo} onChange={(e) => setPTo(e.target.value.replace(/\D/g, ""))} disabled={bookId === ""} />
            </div>
            <input className={field} placeholder="문항 (예: 12–30번)" aria-label="문항" value={problems} onChange={(e) => setProblems(e.target.value)} disabled={bookId === ""} />
          </div>
        ) : null}
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">설명</span>
          <textarea rows={3} maxLength={300} className="rounded-[10px] border border-[#DADADA] p-3 text-[15px] outline-none focus:border-black" value={desc} onChange={(e) => setDesc(e.target.value)} />
        </label>
        <DuePicker value={due} onChange={setDue} />
        <div className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">우선순위</span>
          <div role="radiogroup" className="flex gap-2">
            {(
              [
                ["high", "중요"],
                ["normal", "보통"],
                ["low", "여유"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={priority === k} onClick={() => setPriority(k)} className={`h-10 rounded-[10px] px-4 text-[14px] ${priority === k ? "bg-black font-semibold text-white" : "border border-[#DADADA]"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {a.kind !== "mock" ? (
          <div className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">첨부 자료</span>
            {files.map((m) => (
              <span key={m.id} className="flex items-center justify-between gap-2 text-[14px]">
                <a href={materials.adminUrl(m.id)} target="_blank" rel="noreferrer" className="truncate underline underline-offset-4">
                  {m.file_name}
                </a>
                <button type="button" onClick={() => removeFile(m.id)} className="h-8 px-2 text-[13px] underline">
                  빼기
                </button>
              </span>
            ))}
            <label className="flex h-10 cursor-pointer items-center justify-center rounded-[10px] border border-dashed border-[#BDBDBD] text-[14px]">
              PDF·사진 더하기
              <input type="file" multiple accept="application/pdf,image/*" className="sr-only" onChange={(e) => addFiles(Array.from(e.target.files ?? []))} />
            </label>
          </div>
        ) : null}
        {a.submissions?.length ? <p className="m-0 text-[13px] text-[#5C5C5C]">학생이 낸 파일 {a.submissions.length}개와 채점은 그대로 남아요.</p> : null}
        {error ? (
          <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
            {error}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="h-12 rounded-xl bg-[#F0F0F0] text-[15px] font-semibold">
            닫기
          </button>
          <button type="submit" disabled={busy} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
            {busy ? "저장하는 중" : "저장"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- 복제 */

export function DuplicateDialog({ a, students: given, onClose, onDone }: { a: Assignment; students: StudentPick[]; onClose: () => void; onDone: () => void }) {
  const [picked, setPicked] = useState<number[]>([a.student_id]);
  const [students, setStudents] = useState<StudentPick[]>(given);
  useEffect(() => {
    // From one student's screen the list holds only that student; offer everyone for 복제.
    if (given.length <= 1) roster.picks().then(setStudents).catch(() => undefined);
  }, [given.length]);
  const [due, setDue] = useState(isoToLocal(a.due_at));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const go = async () => {
    if (!picked.length) return setError("받을 학생을 골라 주세요.");
    setBusy(true);
    setError("");
    try {
      const made = await assignManage.duplicate(a.id, { student_ids: picked, due_at: localToIso(due) || null });
      toast(`${made.length}개 복제했어요.`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "복제하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="과제 복제" onClose={onClose}>
      <p className="m-0 text-[15px]">
        <b>{a.title}</b>을 이름·설명·교재 범위·자료 그대로 새 과제로 만들어요.{a.series ? " FIX/PATCH는 다음 번호가 붙어요." : ""}
      </p>
      {students.length > 1 ? (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 p-0 text-[14px] font-semibold">받을 학생</legend>
          <div className="grid max-h-[220px] grid-cols-2 gap-1 overflow-y-auto">
            {students.map((s) => (
              <label key={s.id} className="flex h-10 items-center gap-2 rounded-lg px-2 text-[15px] hover:bg-[#F6F6F6]">
                <input type="checkbox" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} className="h-4 w-4 accent-black" />
                {s.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <DuePicker value={due} onChange={setDue} label="새 마감" />
      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}
      <button type="button" onClick={go} disabled={busy} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
        {busy ? "복제하는 중" : picked.length > 1 ? `${picked.length}명에게 복제` : "복제"}
      </button>
    </Sheet>
  );
}

/* ---------------------------------------------------------------- 여러 개 */

export function BulkBar({ ids, onClear, onDone }: { ids: number[]; onClear: () => void; onDone: () => void }) {
  const [dueOpen, setDueOpen] = useState(false);
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  if (!ids.length) return null;
  const run = async (act: "due" | "cancel" | "hide" | "delete") => {
    if (act === "delete" && !window.confirm(`${ids.length}개 과제를 삭제할까요? 제출·채점 기록이 있는 과제도 기록은 지우지 않고 남겨요.`)) return;
    if (act === "cancel" && !window.confirm(`${ids.length}개 과제를 취소할까요? 학생 화면에서 빠지고, 기록은 남아요.`)) return;
    setBusy(true);
    try {
      const keep = [...ids];
      const r = await assignManage.bulk(keep, act, act === "due" ? { due_at: localToIso(due) } : {});
      onDone();
      onClear();
      setDueOpen(false);
      const back = act === "cancel" ? "restore" : act === "hide" ? "unhide" : act === "delete" ? "undelete" : null;
      toast(r.message, back ? { action: { label: "되돌리기", run: () => assignManage.bulk(keep, back).then(onDone) } } : {});
    } catch (e) {
      toast(e instanceof Error ? e.message : "바꾸지 못했어요.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  const b = "h-10 rounded-[10px] px-3 text-[14px] font-medium hover:bg-white/10 disabled:opacity-50";
  return (
    <>
      <div className="sticky bottom-3 z-20 mx-auto mt-3 flex w-fit max-w-full flex-wrap items-center gap-1 rounded-2xl bg-[#1A1A1A] px-3 py-2 text-white shadow-[0_8px_24px_rgba(0,0,0,0.25)]" role="toolbar" aria-label="고른 과제">
        <span className="px-2 text-[14px] font-semibold">{ids.length}개 선택</span>
        <button type="button" disabled={busy} onClick={() => setDueOpen(true)} className={b}>
          마감 바꾸기
        </button>
        <button type="button" disabled={busy} onClick={() => run("hide")} className={b}>
          숨기기
        </button>
        <button type="button" disabled={busy} onClick={() => run("cancel")} className={b}>
          취소
        </button>
        <button type="button" disabled={busy} onClick={() => run("delete")} className={`${b} text-[#FFB59E]`}>
          삭제
        </button>
        <button type="button" onClick={onClear} className={`${b} text-white/70`}>
          선택 해제
        </button>
      </div>
      {dueOpen ? (
        <Sheet title={`${ids.length}개 과제 마감 바꾸기`} onClose={() => setDueOpen(false)}>
          <DuePicker value={due} onChange={setDue} label="새 마감" />
          <button type="button" onClick={() => run("due")} disabled={busy || !due} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
            모두 이 마감으로
          </button>
        </Sheet>
      ) : null}
    </>
  );
}
