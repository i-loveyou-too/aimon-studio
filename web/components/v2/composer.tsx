"use client";

import { ClipboardEvent, DragEvent, KeyboardEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { assist, lastHomework, roster, type AssistOut, type AssistPlan, type StudentPick } from "@/lib/v2/api";
import { AssignImport } from "@/components/v2/assign-import";
import { DuePicker, isoToLocal, localToIso } from "@/components/v2/due-picker";
import { toast } from "@/components/v2/toast";

const MAX_FILES = 10;
const EXAMPLES_STUDENT = ["올림포스 82~86쪽 풀기", "패치 05 전체 풀기 (첨부)", "다음 수업 전까지", "숙제 전부 내일까지 연장"];
const EXAMPLES_ALL = ["윤지 올림포스 82~86쪽 다음 수업 전까지", "윤지 숙제 전부 내일까지 연장", "방금 올린 패치 주리한테도 줘", "예서 일품 숙제 취소"];

function kb(size: number) {
  return size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(size / 1024))}KB`;
}

/** Always 한국 시간, whatever the computer's clock is set to. */
function when(iso: string | null) {
  if (!iso) return "마감 없음";
  const k = new Date(Date.parse(iso) + 9 * 3600_000);
  return `${k.getUTCMonth() + 1}/${k.getUTCDate()}(${"일월화수목금토"[k.getUTCDay()]}) ${String(k.getUTCHours()).padStart(2, "0")}:${String(k.getUTCMinutes()).padStart(2, "0")}`;
}

/**
 * 과제는 카톡 보내듯: 글 한 칸 + 파일. 등록이면 나눈 결과를 확인하고 등록, 수정이면 바뀔 내용을 보고 실행.
 * Text and files stay in the box until something is actually done, so nothing is lost when AI fails.
 */
export function Composer({
  studentId = null,
  students,
  onChanged,
  autoFocus = false,
}: {
  studentId?: number | null;
  students: StudentPick[];
  onChanged?: () => void;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [out, setOut] = useState<AssistOut | null>(null);
  const [focused, setFocused] = useState(autoFocus);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const [everyone, setEveryone] = useState<StudentPick[]>(students);

  // 학생 화면 gives only that student; picking 누구 / 받을 학생 needs everyone
  useEffect(() => {
    if (students.length > 1) setEveryone(students);
    else if (out && (out.mode === "need_student" || out.plan?.action === "duplicate")) roster.picks().then(setEveryone).catch(() => setEveryone(students));
  }, [students, out]);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text, focused]);

  const addFiles = (list: File[]) => {
    const ok = list.filter((f) => f.type === "application/pdf" || f.type.startsWith("image/") || f.name.toLowerCase().endsWith(".pdf"));
    if (ok.length < list.length) toast("PDF나 사진만 올릴 수 있어요.", { tone: "error" });
    setFiles((cur) => {
      const next = [...cur, ...ok].slice(0, MAX_FILES);
      if (cur.length + ok.length > MAX_FILES) toast(`파일은 ${MAX_FILES}개까지예요.`, { tone: "error" });
      return next;
    });
    setFocused(true);
  };
  const onPaste = (e: ClipboardEvent) => {
    const list = Array.from(e.clipboardData.files);
    if (list.length) {
      e.preventDefault();
      addFiles(list);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    addFiles(Array.from(e.dataTransfer.files));
  };

  const reset = () => {
    setText("");
    setFiles([]);
    setOut(null);
    setError("");
  };

  const send = async (forStudent?: number) => {
    if (!text.trim() && !files.length) {
      area.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await assist.send({ text, studentId: forStudent ?? studentId, files });
      setOut(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : "보내지 못했어요. 쓴 내용은 그대로 있어요.");
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
  };

  const open = focused || !!text || !!files.length;
  const examples = studentId ? EXAMPLES_STUDENT : EXAMPLES_ALL;

  // 등록: the review takes over; closing it brings the box back with the text still in it
  if (out?.mode === "register" && out.draft)
    return (
      <AssignImport
        initial={out.draft}
        studentId={out.draft.student_id}
        students={students}
        onClose={() => setOut(null)}
        onDone={() => {
          reset();
          onChanged?.();
        }}
      />
    );

  return (
    <section aria-label="과제 쓰기" className="flex flex-col gap-3" onPaste={onPaste} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div className={`v2-composer-box flex flex-col rounded-2xl border bg-white transition-shadow ${open ? "border-black shadow-[0_6px_20px_rgba(0,0,0,0.08)]" : "border-[#DCD8CC]"}`}>
        <label htmlFor="composer-text" className="sr-only">
          할 일
        </label>
        <textarea
          id="composer-text"
          ref={area}
          rows={open ? 3 : 1}
          autoFocus={autoFocus}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onKeyDown={onKey}
          placeholder={studentId ? "숙제를 카톡 보내듯 쓰세요. 한 줄에 하나씩, 파일은 끌어다 놓기" : "누구에게 무엇을, 또는 무엇을 바꿀지 쓰세요"}
          className="min-h-[52px] w-full resize-none rounded-2xl bg-transparent px-4 pt-[14px] text-[16px] leading-[1.6] outline-none placeholder:text-[#8C8778]"
        />
        {files.length ? (
          <ul className="m-0 flex list-none flex-wrap gap-2 px-3 pb-1 pt-2" aria-label="첨부한 파일">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex h-9 max-w-full items-center gap-2 rounded-full bg-[#F3F1EA] pl-3 pr-1 text-[14px]">
                <span aria-hidden="true">{f.type.startsWith("image/") ? "🖼" : "📄"}</span>
                <span className="min-w-0 max-w-[220px] truncate">{f.name}</span>
                <span className="text-[12px] text-[#6E6B62]">{kb(f.size)}</span>
                <button type="button" aria-label={`${f.name} 빼기`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="h-7 w-7 rounded-full text-[16px] hover:bg-[#E6E2D6]">
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {open ? (
          <div className="flex flex-wrap items-center gap-2 px-2 pb-2 pt-1">
            <button type="button" onClick={() => picker.current?.click()} className="flex h-10 items-center gap-1 rounded-[10px] px-3 text-[14px] hover:bg-[#F3F1EA]">
              <span aria-hidden="true">📎</span> 파일
            </button>
            <input ref={picker} type="file" multiple accept="application/pdf,image/*" className="sr-only" onChange={(e) => addFiles(Array.from(e.target.files ?? []))} />
            {!text ? <span className="min-w-0 flex-1 sm:hidden" /> : null}
            {!text ? (
              <div className="hidden min-w-0 flex-1 flex-wrap gap-1 sm:flex">
                {examples.map((x) => (
                  <button key={x} type="button" onClick={() => setText((t) => (t ? `${t}\n${x}` : x))} className="h-8 rounded-full border border-[#E2DFD6] px-3 text-[13px] text-[#5E5B52] hover:border-[#BDB9AE]">
                    {x}
                  </button>
                ))}
              </div>
            ) : (
              <span className="min-w-0 flex-1 text-[12px] text-[#8C8778]">⌘↵ 로 보내기</span>
            )}
            <button type="button" onClick={() => send()} disabled={busy || (!text.trim() && !files.length)} className="h-10 rounded-[10px] bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-40">
              {busy ? "읽는 중" : "보내기"}
            </button>
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
          {error}
        </p>
      ) : null}

      {out?.mode === "need_student" ? (
        <div className="flex flex-col gap-2 rounded-2xl border border-[#E2DFD6] bg-[#FBFAF6] p-4">
          <p className="m-0 text-[15px] font-semibold">{out.message}</p>
          <div className="flex flex-wrap gap-2">
            {(out.candidates.length ? out.candidates : everyone).map((s) => (
              <button key={s.id} type="button" onClick={() => send(s.id)} disabled={busy} className="h-10 rounded-full border border-[#CFCABB] bg-white px-4 text-[15px] hover:border-black">
                {s.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {out?.mode === "route" && out.route ? (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E2DFD6] bg-[#FBFAF6] p-4">
          <p className="m-0 min-w-0 flex-1 text-[15px]">{out.message}</p>
          <button
            type="button"
            onClick={() => navigator.clipboard?.writeText(out.text).then(() => toast("쓴 내용을 복사했어요."), () => undefined)}
            className="h-10 rounded-[10px] border border-[#CFCABB] bg-white px-3 text-[14px]"
          >
            쓴 내용 복사
          </button>
          <Link href={out.route.href} className="flex h-10 items-center rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white">
            {out.route.label}
          </Link>
        </div>
      ) : null}

      {out?.mode === "edit" && out.plan ? (
        <PlanCard
          plan={out.plan}
          students={everyone}
          onCancel={() => setOut(null)}
          onDone={() => {
            reset();
            onChanged?.();
          }}
        />
      ) : null}
    </section>
  );
}

/** 바뀔 내용을 먼저 보여 주고, 확인을 눌러야 실행. 실행 뒤엔 토스트에서 되돌리기. */
function PlanCard({ plan, students, onCancel, onDone }: { plan: AssistPlan; students: StudentPick[]; onCancel: () => void; onDone: () => void }) {
  const [picked, setPicked] = useState<Set<number>>(new Set(plan.items.filter((i) => i.selected).map((i) => i.id)));
  const [due, setDue] = useState(isoToLocal((plan.params.due_at as string) ?? null));
  const [targets, setTargets] = useState<number[]>((plan.params.student_ids as number[]) ?? []);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const relative = plan.params.relative_days as number | undefined;
  const needsDue = (plan.action === "due" && !relative) || plan.action === "repeat" || plan.action === "duplicate";
  const visible = showAll ? plan.items : plan.items.filter((i) => i.selected || picked.has(i.id)).concat(picked.size ? [] : plan.items.slice(0, 8));
  const uniqueVisible = visible.filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i);
  const destructive = plan.action === "delete" || plan.action === "cancel";

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const params: Record<string, unknown> = { ...plan.params };
      if (needsDue && due) params.due_at = localToIso(due);
      if (plan.action === "due" && !relative && !due) throw new Error("새 마감을 골라 주세요.");
      if (plan.action === "duplicate") {
        if (!targets.length) throw new Error("누구에게 줄지 골라 주세요.");
        params.student_ids = targets;
      }
      const r = await assist.execute({ action: plan.action, ids: Array.from(picked), params });
      lastHomework.set(r.created_ids.length ? r.created_ids : r.changed_ids);
      toast(r.message, {
        action: r.undo
          ? {
              label: "되돌리기",
              run: async () => {
                try {
                  await assist.execute(r.undo!);
                  toast("되돌렸어요.");
                  onDone();
                } catch (e) {
                  toast(e instanceof Error ? e.message : "되돌리지 못했어요.", { tone: "error" });
                }
              },
            }
          : undefined,
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "실행하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-black bg-white p-4" role="region" aria-label="바뀔 내용 확인">
      <div className="flex flex-col gap-1">
        <span className="text-[13px] text-[#6E6B62]">실행 전에 확인해 주세요</span>
        <h3 className="m-0 text-[17px] font-bold">{plan.summary}</h3>
      </div>
      {plan.warnings.map((w) => (
        <p key={w} className="m-0 text-[14px] text-[#8A5200]">
          {w}
        </p>
      ))}

      {needsDue ? <DuePicker value={due} onChange={setDue} label={plan.action === "due" ? "새 마감" : "새 과제 마감"} /> : null}
      {plan.action === "duplicate" ? (
        <div className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">받을 학생</span>
          <div className="flex flex-wrap gap-2">
            {students.map((s) => {
              const on = targets.includes(s.id);
              return (
                <button key={s.id} type="button" aria-pressed={on} onClick={() => setTargets((t) => (on ? t.filter((x) => x !== s.id) : [...t, s.id]))}
                  className={`h-9 rounded-full px-3 text-[14px] ${on ? "bg-black text-white" : "border border-[#DADADA] bg-white"}`}>
                  {s.name}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <ul className="m-0 flex list-none flex-col divide-y divide-[#EEEBE3] rounded-xl border border-[#E6E2D6] p-0">
        {uniqueVisible.map((i) => {
          const on = picked.has(i.id);
          return (
            <li key={i.id}>
              <label className="flex min-h-[52px] cursor-pointer items-center gap-3 px-3 py-2">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    setPicked((cur) => {
                      const n = new Set(cur);
                      if (n.has(i.id)) n.delete(i.id);
                      else if (plan.action === "replace_files") return new Set([i.id]);
                      else n.add(i.id);
                      return n;
                    })
                  }
                  className="h-5 w-5 flex-none accent-black"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className={`truncate text-[15px] ${i.cancelled ? "line-through text-[#8C8778]" : ""}`}>
                    <span className="text-[#6E6B62]">{i.student_name} · </span>
                    {i.title}
                  </span>
                  <span className="text-[13px] text-[#6E6B62]">
                    {when(i.due_at)}
                    {on && (i.after || (plan.action === "due" && due)) ? (
                      <b className="ml-2 text-black">→ {plan.action === "due" && !relative && due ? when(localToIso(due)) : i.after}</b>
                    ) : null}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {!showAll && plan.items.length > uniqueVisible.length ? (
        <button type="button" onClick={() => setShowAll(true)} className="self-start text-[14px] underline underline-offset-4">
          다른 과제 {plan.items.length - uniqueVisible.length}개 더 보기
        </button>
      ) : null}

      {error ? (
        <p className="m-0 text-[15px] text-[#B33F00]" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-11 rounded-[10px] border border-[#DADADA] px-4 text-[15px]">
          그만두기
        </button>
        <button type="button" onClick={run} disabled={busy || !picked.size} className={`h-11 rounded-[10px] px-5 text-[15px] font-semibold text-white disabled:opacity-40 ${destructive ? "bg-[#B33F00]" : "bg-black"}`}>
          {busy ? "실행 중" : `${picked.size}개 ${plan.label}`}
        </button>
      </div>
    </div>
  );
}
