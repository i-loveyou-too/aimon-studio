"use client";

import { useCallback, useEffect, useMemo, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { assignManage, materials, v2, type AdminAssignment, type AssignmentStatus, type LessonBrief } from "@/lib/v2/api";
import { addDays, kstIso, shortDateTime, ymd } from "@/lib/v2/format";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { CreateAssignmentDialog } from "@/components/v2/create-assignment-dialog";
import { useAdminSession } from "@/lib/v2/session";
import { STATUS_LABEL, StatusTag } from "@/components/v2/status-icon";
import { NewSubmissionBadge } from "@/components/v2/new-submission-badge";
import { SubmissionHistory } from "@/components/v2/submission-history";
import { HandBox } from "@/components/v2/hand";
import { BulkBar, DuplicateDialog, EditAssignmentDialog, MoreMenu, runAction, type MenuAction } from "@/components/v2/assignment-actions";
import { Composer } from "@/components/v2/composer";
import { ASSIGNMENTS_CHANGED } from "@/components/v2/assistant-sheet";
import { toast } from "@/components/v2/toast";
import Link from "next/link";

const ORDER: AssignmentStatus[] = ["review", "late", "resubmit", "pending"];
const QUICK_MEMOS = ["풀이 과정을 더 써 줘", "사진이 흐려", "빠진 문제가 있어"];

type Tab = "open" | "review" | "not_submitted" | "done" | "cancelled";

/** Also embedded in the 학생 화면 with lockedStudent: no sidebar, only that student. */
export function AssignmentsBoard({ lockedStudent = null, seriesOnly = false }: { lockedStudent?: number | null; seriesOnly?: boolean }) {
  const search = useSearchParams();
  const admin = useAdminSession();
  const [items, setItems] = useState<AdminAssignment[]>([]);
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [tab, setTab] = useState<Tab>("open");
  const [studentFilter, setStudentFilter] = useState<number | null>(lockedStudent ?? (Number(search.get("student")) || null));
  const [query, setQuery] = useState("");
  const [selId, setSelId] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [creating, setCreating] = useState(false);
  const [createKind, setCreateKind] = useState<"mock" | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<AdminAssignment | null>(null);
  const [copying, setCopying] = useState<AdminAssignment | null>(null);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const rows = await v2.admin.assignments();
      setItems(rows);
      setLoaded(true);
      setRefreshKey((k) => k + 1);
      setPicked((p) => p.filter((id) => rows.some((r) => r.id === id)));
      setSelId((cur) => (cur && rows.some((r) => r.id === cur) ? cur : rows.find((r) => r.status === "review" && !r.cancelled_at)?.id ?? null));
    } catch (e) {
      setError(e instanceof Error ? e.message : "과제를 불러오지 못했어요.");
    }
  }, []);

  useEffect(() => {
    // the ⌘J sheet changed homework somewhere: show it here too
    const on = () => load();
    window.addEventListener(ASSIGNMENTS_CHANGED, on);
    return () => window.removeEventListener(ASSIGNMENTS_CHANGED, on);
  }, [load]);

  useEffect(() => {
    if (!admin) return;
    load();
    (lockedStudent ? roster.picks(["active", "paused", "left"]).then((r) => r.filter((x) => x.id === lockedStudent)) : roster.picks()).then(setStudents).catch(() => undefined);
  }, [admin, load, lockedStudent]);

  const visible = useMemo(() => {
    const q = query.trim();
    return items.filter(
      (a) =>
        (studentFilter === null || a.student_id === studentFilter) &&
        (!seriesOnly || !!a.series) &&
        (!q || a.student_name.includes(q) || a.title.includes(q) || (a.textbook_label ?? "").includes(q)),
    );
  }, [items, studentFilter, query, seriesOnly]);

  const live = visible.filter((a) => !a.cancelled_at);
  const cancelled = visible.filter((a) => a.cancelled_at);
  const counts = useMemo(() => ({
    open: live.filter((a) => a.status !== "done").length,
    review: live.filter((a) => a.status === "review" || a.status === "resubmit").length,
    not_submitted: live.filter((a) => a.status === "late" || a.status === "pending").length,
    done: live.filter((a) => a.status === "done").length,
    cancelled: cancelled.length,
  }), [live, cancelled]);

  const groups = useMemo(() => {
    if (tab === "cancelled") return cancelled.length ? [{ key: "cancelled", label: "취소한 과제", items: cancelled }] : [];
    if (tab === "done") return counts.done ? [{ key: "done", label: "완료한 과제", items: live.filter((a) => a.status === "done") }] : [];
    const statuses: AssignmentStatus[] = tab === "review" ? ["review", "resubmit"] : tab === "not_submitted" ? ["late", "pending"] : ORDER;
    return statuses
      .map((k) => ({ key: k, label: STATUS_LABEL[k], items: live.filter((a) => a.status === k) }))
      .filter((g) => g.items.length);
  }, [tab, live, cancelled, counts.done]);
  const shownIds = groups.flatMap((g) => g.items.map((a) => a.id));

  const sel = items.find((a) => a.id === selId) ?? null;
  const importStudent = lockedStudent ?? studentFilter;

  const act = (a: AdminAssignment, k: MenuAction) => {
    if (k === "edit") return setEditing(a);
    if (k === "duplicate") return setCopying(a);
    const reason = k === "cancel" ? window.prompt(`"${a.title}"을 취소할까요? 학생 화면에서 빠지고 기록은 남아요.\n사유 (선택):`, "") : undefined;
    if (k === "cancel" && reason === null) return;
    runAction(a, k, load, reason ?? undefined);
  };
  const togglePick = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  if (!admin) return null;

  return (
    <div className={lockedStudent ? "flex min-w-0 flex-wrap" : "flex min-h-screen flex-wrap content-start md:content-stretch"}>
      {lockedStudent ? null : <TeacherSidebar active="assignments" students={students} studentFilter={studentFilter} refreshKey={refreshKey} />}

      <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
        <div className="min-w-0 flex-[999_1_540px] px-4 pb-10 pt-[26px] md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-[6px]">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">{seriesOnly ? "FIX / PATCH" : lockedStudent ? "과제" : "과제 업무함"}</h1>
              <p className="m-0 text-[14px] text-[#4A4A4A]">
                {counts.open ? <><strong className="font-semibold text-black">진행 중 {counts.open}개</strong>{counts.review ? ` · 확인 필요 ${counts.review}개` : " · 완료한 과제는 완료함에 모아뒀어요."}</> : "진행 중인 과제가 없어요. 완료함에서 지난 과제를 볼 수 있어요."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex h-10 items-center gap-2 rounded-[10px] border border-[#DADADA] px-3">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5C5C5C" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="6.5" />
                  <path d="M16 16l4 4" />
                </svg>
                <span className="sr-only">검색</span>
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={lockedStudent ? "과제나 교재 이름" : "학생이나 과제 이름"} className="w-[140px] border-0 bg-transparent text-[15px] outline-none" />
              </label>
              <div className="relative">
                <button type="button" aria-haspopup="menu" aria-expanded={addOpen} onClick={() => setAddOpen((v) => !v)} className="flex h-10 items-center gap-2 rounded-[10px] border border-[#CFCABB] bg-white px-3 text-[14px]">
                  직접 입력 <span aria-hidden="true">▾</span>
                </button>
                {addOpen ? (
                  <ul role="menu" className="absolute right-0 top-12 z-30 m-0 w-[240px] list-none rounded-xl border border-[#E2DFD6] bg-white p-1 shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
                    {(
                      [
                        ["direct", "과제 하나 직접 입력", "칸을 채워서 정확하게"],
                        ["mock", "모의고사 내기", "등록된 시험지·새로 올리기·성적만"],
                      ] as const
                    ).map(([k, label, hint]) => (
                      <li key={k}>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setAddOpen(false);
                            setCreateKind(k === "mock" ? "mock" : null);
                            setCreating(true);
                          }}
                          className="flex w-full flex-col items-start rounded-lg px-3 py-2 text-left hover:bg-[#F3F1EA]"
                        >
                          <span className="text-[15px] font-semibold">{label}</span>
                          <span className="text-[12px] text-[#6E6B62]">{hint}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          </div>
          {error ? <p className="mt-3 text-[15px] text-[#B33F00]">{error}</p> : null}

          {!seriesOnly ? (
            <div className="mt-5">
              <Composer studentId={importStudent} students={students} onChanged={load} />
            </div>
          ) : null}

          <div role="tablist" aria-label="과제 분류" className="mt-6 flex gap-1 overflow-x-auto border-b border-[#E6E6E6]">
            {([
              ["open", "진행 중"],
              ["review", "확인 필요"],
              ["not_submitted", "미제출"],
              ["done", "완료함"],
              ["cancelled", "취소됨"],
            ] as [Tab, string][]).map(([k, label]) =>
              k === "cancelled" && !counts.cancelled ? null : (
                <button
                  key={k}
                  role="tab"
                  aria-selected={tab === k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={`flex h-12 flex-none items-center gap-2 px-3 text-[14px] transition-colors ${tab === k ? "font-semibold text-black shadow-[inset_0_-2px_0_#000]" : "text-[#666] hover:text-black"}`}
                >
                  {label}
                  <span className={`min-w-5 rounded-full px-1.5 py-0.5 text-[12px] tabular-nums ${tab === k ? "bg-[#F0EEE8] font-semibold text-black" : "bg-[#F7F6F2] text-[#777]"}`}>{counts[k]}</span>
                </button>
              ),
            )}
          </div>

          {shownIds.length ? (
            <label className="mt-3 flex w-fit items-center gap-2 px-1 text-[13px] text-[#5C5C5C]">
              <input
                type="checkbox"
                className="h-4 w-4 accent-black"
                checked={shownIds.every((id) => picked.includes(id))}
                onChange={(e) => setPicked(e.target.checked ? Array.from(new Set([...picked, ...shownIds])) : picked.filter((id) => !shownIds.includes(id)))}
              />
              보이는 과제 모두 고르기
            </label>
          ) : null}

          {loaded && groups.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-dashed border-[#D0D0D0] px-5 py-10 text-center text-[15px] text-[#4A4A4A]">
              {query ? "찾는 과제가 없어요." : tab === "done" ? "완료한 과제가 아직 없어요." : tab === "review" ? "확인할 제출이 없어요." : tab === "not_submitted" ? "미제출 과제가 없어요." : "진행 중인 과제가 없어요."}
              {!query && tab === "open" ? (
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <button type="button" onClick={() => { setCreateKind(null); setCreating(true); }} className="h-10 rounded-[10px] bg-black px-3 text-[14px] font-semibold text-white">
                    직접 입력
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {groups.map((g) => (
            <section key={g.key} className="mt-4" aria-label={g.label}>
              <h2 className="m-0 flex h-9 items-center gap-2 px-1 text-[14px] font-bold">
                {g.label}
                <span className="font-medium text-[#5C5C5C]">{g.items.length}</span>
              </h2>
              <ul className="m-0 list-none divide-y divide-[#EFEFEF] rounded-xl border border-[#E8E8E8] p-0">
                {g.items.map((a) => {
                  const on = selId === a.id;
                  return (
                    <li key={a.id} className={`flex items-start gap-2 px-2 py-2 ${on ? "bg-[#FFF9DB]" : "bg-white hover:bg-[#FAFAF7]"}`}>
                      <input type="checkbox" aria-label={`${a.title} 고르기`} checked={picked.includes(a.id)} onChange={() => togglePick(a.id)} className="mt-[14px] h-4 w-4 flex-none accent-black" />
                      <button
                        type="button"
                        onClick={() => {
                          setSelId(a.id);
                          setDetailOpen(true);
                        }}
                        aria-pressed={on}
                        className="grid min-w-0 flex-1 grid-cols-1 items-center gap-x-4 gap-y-1 rounded-lg px-1 py-[6px] text-left md:grid-cols-[minmax(0,1fr)_120px_120px_110px]"
                      >
                        <span className="flex min-w-0 flex-col gap-[2px]">
                          <span className="flex min-w-0 items-center gap-2">
                            {a.priority === "high" ? <span className="flex-none rounded bg-[#FFE45C] px-[5px] text-[11px] font-bold">중요</span> : null}
                            <span className={`truncate text-[15px] font-semibold ${a.cancelled_at ? "text-[#8A877D] line-through" : ""}`}>{a.title}</span>
                            {a.hidden_at ? <span className="flex-none rounded border border-[#BDB9AE] px-[5px] text-[11px] text-[#6E6B62]">숨김</span> : null}
                          </span>
                          <span className="truncate text-[13px] text-[#5C5C5C]">
                            {[lockedStudent ? null : a.student_name, a.textbook_label, a.lesson_label, a.materials?.length ? `자료 ${a.materials.length}` : null, a.cancel_reason ? `취소: ${a.cancel_reason}` : null]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className={`text-[13px] md:text-[14px] ${a.status === "late" && !a.cancelled_at ? "font-semibold text-[#B33F00]" : "text-[#4A4A4A] md:text-black"}`}>
                          <span className="md:hidden">마감 </span>
                          {shortDateTime(a.due_at)}
                        </span>
                        <span className="hidden flex-col text-[14px] md:flex">
                          <span>{a.teacher_completed_at ? "선생님 완료" : a.submitted_at ? shortDateTime(a.submitted_at) : "안 냄"}</span>
                          {a.files_label ? <span className="text-[12px] text-[#5C5C5C]">{a.files_label}</span> : null}
                        </span>
                        <span>{a.cancelled_at ? <span className="text-[13px] text-[#8A877D]">취소됨</span> : <span className="inline-flex flex-wrap items-center gap-1"><StatusTag status={a.status} lateDays={a.late_days} /><NewSubmissionBadge a={a} /></span>}</span>
                      </button>
                      <MoreMenu a={a} onPick={(k) => act(a, k)} />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          <BulkBar ids={picked} onClear={() => setPicked([])} onDone={load} />
        </div>

        <aside
          aria-label="선택한 과제"
          className={`${detailOpen && sel ? "fixed inset-0 z-40 flex overflow-y-auto bg-white" : "hidden"} w-full min-w-0 flex-col gap-[22px] px-4 pb-8 pt-4 md:static md:z-auto md:flex md:w-auto md:min-w-[300px] md:max-w-[420px] md:flex-[1_1_360px] md:border-l md:border-[#E8E8E8] md:px-[26px] md:pt-[26px]`}
        >
          <button type="button" onClick={() => setDetailOpen(false)} className="flex h-10 w-fit items-center gap-1 text-[15px] md:hidden">
            ‹ 목록으로
          </button>
          {sel ? <DetailPanel key={sel.id} a={sel} onChanged={load} onEdit={setEditing} /> : <p className="text-[15px] text-[#4A4A4A]">과제를 고르면 여기에서 확인하고 채점할 수 있어요.</p>}
        </aside>
      </main>

      {creating ? (
        <CreateAssignmentDialog
          students={students}
          lockStudent={lockedStudent !== null}
          initialKind={createKind ?? (seriesOnly ? "FIX" : "basic")}
          defaultStudent={studentFilter}
          onClose={() => setCreating(false)}
          onCreated={(message) => {
            setCreating(false);
            toast(message ?? "과제를 냈어요.");
            load();
          }}
        />
      ) : null}
      {editing ? (
        <EditAssignmentDialog
          a={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            load();
          }}
        />
      ) : null}
      {copying ? (
        <DuplicateDialog
          a={copying}
          students={lockedStudent ? students : students}
          onClose={() => setCopying(null)}
          onDone={() => {
            setCopying(null);
            load();
          }}
        />
      ) : null}
    </div>
  );
}

function DetailPanel({ a, onChanged, onEdit }: { a: AdminAssignment; onChanged: () => void; onEdit: (assignment: AdminAssignment) => void }) {
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nextLesson, setNextLesson] = useState<LessonBrief | null>(null);
  const [dueChoice, setDueChoice] = useState<string>("next");
  const [customDue, setCustomDue] = useState("");
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyDate, setProxyDate] = useState(() => ymd(new Date()));
  const [proxyPurpose, setProxyPurpose] = useState<"result" | "note">("result");
  const [proxyFiles, setProxyFiles] = useState<File[]>([]);

  useEffect(() => {
    if (a.status !== "late") return;
    v2.admin
      .lessons(a.student_id)
      .then((ls) => {
        const now = Date.now();
        const upcoming = ls.filter((l) => Date.parse(l.starts_at) > now).sort((x, y) => Date.parse(x.starts_at) - Date.parse(y.starts_at));
        setNextLesson(upcoming[0] ?? null);
        if (!upcoming[0]) setDueChoice("tmr");
      })
      .catch(() => setDueChoice("tmr"));
  }, [a.status, a.student_id]);

  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const today = ymd(new Date());
  const dueOptions = [
    { k: "today", label: "오늘", iso: kstIso(today, 22) },
    { k: "tmr", label: "내일", iso: kstIso(addDays(today, 1), 22) },
    ...(nextLesson ? [{ k: "next", label: "다음 수업 전", iso: nextLesson.starts_at }] : []),
  ];
  const chosenIso = dueChoice === "custom" ? (customDue ? `${customDue}:00+09:00` : "") : dueOptions.find((o) => o.k === dueChoice)?.iso ?? "";

  return (
    <>
      <div className="flex flex-col gap-2">
        <span className="text-[14px] text-[#4A4A4A]">
          {a.student_name}
          {a.lesson_label ? `, ${a.lesson_label}` : ""}
        </span>
        <h2 className="m-0 text-[21px] font-bold leading-[1.4] tracking-[-0.025em]">{a.title}</h2>
        <span className="flex flex-wrap items-center gap-2">
          <StatusTag status={a.status} lateDays={a.late_days} size="md" />
          <NewSubmissionBadge a={a} />
        </span>
      </div>

      {!a.cancelled_at ? <section className="border-b border-[#E5E5E5] pb-4">
        <button type="button" onClick={() => setProxyOpen(!proxyOpen)} className="text-[14px] font-semibold underline underline-offset-4">카톡 제출본 대신 등록</button>
        {proxyOpen ? <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[#F8F8F6] p-3 text-[14px]">
          <label>실제 학생 제출일<input type="date" value={proxyDate} onChange={(e) => setProxyDate(e.target.value)} className="mt-1 block h-10 w-full rounded-lg border border-[#DDD] bg-white px-2" /></label>
          {a.kind === "mock" ? <label>자료 종류<select value={proxyPurpose} onChange={(e) => setProxyPurpose(e.target.value as "result" | "note")} className="mt-1 block h-10 w-full rounded-lg border border-[#DDD] bg-white px-2"><option value="result">학생 풀이</option><option value="note">오답노트</option></select></label> : null}
          <label onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); setProxyFiles(Array.from(e.dataTransfer.files)); }} className="rounded-lg border border-dashed border-[#AAA] bg-white p-3">PDF·사진 드래그 또는 여러 개 선택<input type="file" accept="application/pdf,image/*" multiple onChange={(e) => setProxyFiles(Array.from(e.target.files || []))} className="mt-2 block w-full text-[13px]" /></label>
          {proxyFiles.length ? <span>{proxyFiles.length}개 파일</span> : null}
          <button type="button" disabled={busy || !proxyFiles.length || !proxyDate} onClick={() => run(async () => { await assignManage.proxySubmit(a.id, proxyFiles, `${proxyDate}T12:00:00+09:00`, proxyPurpose); setProxyOpen(false); setProxyFiles([]); })} className="h-10 rounded-lg bg-[#171717] px-3 font-semibold text-white disabled:opacity-40">제출 이력에 추가</button>
        </div> : null}
      </section> : null}

      {a.kind !== "mock" ? (
        <div className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">학생에게 준 자료</span>
          {(a.materials ?? []).map((m) => (
            <span key={m.id} className="flex items-center justify-between gap-2 text-[14px]">
              <a href={materials.adminUrl(m.id)} target="_blank" rel="noreferrer" className="truncate underline underline-offset-4">
                {m.file_name}
              </a>
              <button
                type="button"
                disabled={busy}
                onClick={() => window.confirm("이 자료를 뺄까요? 학생 화면에서도 사라져요.") && run(() => materials.remove(a.id, m.id))}
                className="h-8 flex-none px-2 text-[13px] underline"
              >
                빼기
              </button>
            </span>
          ))}
          <label className="flex h-10 cursor-pointer items-center justify-center rounded-[10px] border border-dashed border-[#BDBDBD] text-[14px]">
            PDF·사진 자료 더하기
            <input
              type="file"
              multiple
              accept="application/pdf,image/*"
              className="sr-only"
              disabled={busy}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length) run(() => materials.add(a.id, files));
              }}
            />
          </label>
        </div>
      ) : null}

      {a.kind === "mock" ? (
        <div className="flex flex-col gap-3">
          {a.mock_ready ? (
            <>
              <p className="m-0 text-[15px] leading-[1.65] text-[#333]">
                모의고사 과제예요. 답안, 자동 채점, 오답노트를 한 화면에서 보고 성적을 확정해요.
                {a.files_label ? ` 낸 것: ${a.files_label}.` : ""}
              </p>
              <Link href={`/v2/teacher/mock?assignment=${a.id}`} className="flex h-12 items-center justify-center rounded-xl bg-black text-[15px] font-semibold text-white">
                성적 확인 화면 열기
              </Link>
            </>
          ) : (
            <>
              <p className="m-0 text-[15px] leading-[1.65] text-[#333]">모의고사 숙제를 먼저 등록했어요. 시험지를 연결하면 학생이 응시할 수 있어요.</p>
              <button type="button" onClick={() => onEdit(a)} className="flex h-12 items-center justify-center rounded-xl bg-black text-[15px] font-semibold text-white">
                시험지 연결하기
              </button>
            </>
          )}
        </div>
      ) : null}

      {a.kind !== "mock" && a.submissions.length ? (
        <div className="flex flex-col gap-2">
          <SubmissionHistory label="학생 제출 이력" submissions={a.submissions} openUrl={(s) => v2.adminFileUrl(s.id)} thumbnails />
          <p className="m-0 text-[14px] text-[#4A4A4A]">파일을 누르면 새 창에서 크게 열려요. {a.files_label}</p>
        </div>
      ) : null}

      {a.status === "review" && a.kind !== "mock" ? (
        <div className="flex flex-col gap-[18px]">

          <div className="flex flex-col gap-[10px]">
            <label htmlFor="memo" className="text-[15px] font-semibold">
              학생에게 남길 말
            </label>
            <div className="flex flex-wrap gap-[6px]">
              {QUICK_MEMOS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMemo((cur) => (cur ? `${cur} ${m}` : m))}
                  className="h-[34px] rounded-full border border-[#DADADA] bg-white px-3 text-[14px]"
                >
                  {m}
                </button>
              ))}
            </div>
            <textarea
              id="memo"
              rows={3}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="다시 내 달라고 할 때 학생 화면에 그대로 보여요"
              className="resize-none rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.5] outline-none focus:border-black"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!memo.trim()) {
                  setError("다시 내 달라고 할 때는 이유를 한 줄 남겨 주세요.");
                  return;
                }
                run(() => v2.admin.review(a.id, "resubmit", memo));
              }}
              className="h-12 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
            >
              다시 내 달라고 하기
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => v2.admin.review(a.id, "confirm", memo || undefined))}
              className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
            >
              확인 완료
            </button>
          </div>
        </div>
      ) : null}

      {a.status === "late" ? (
        <div className="flex flex-col gap-[18px]">
          <p className="m-0 text-[15px] leading-[1.65] text-[#333]">
            {shortDateTime(a.due_at)} 마감에서 {a.late_days}일 지났어요. 새 마감을 정하면 학생 캘린더에 다시 올라가요.
          </p>
          <fieldset className="m-0 flex flex-col gap-[10px] border-0 p-0">
            <legend className="mb-[10px] p-0 text-[15px] font-semibold">새 마감</legend>
            <div className="grid grid-cols-2 gap-2">
              {dueOptions.map((o) => (
                <button
                  key={o.k}
                  type="button"
                  aria-pressed={dueChoice === o.k}
                  onClick={() => setDueChoice(o.k)}
                  className={`flex h-[58px] flex-col items-center justify-center gap-[2px] rounded-xl bg-white text-[15px] ${dueChoice === o.k ? "border-2 border-black" : "border border-[#DADADA]"}`}
                >
                  <span className="font-semibold">{o.label}</span>
                  <span className="text-[13px] text-[#4A4A4A]">{shortDateTime(o.iso)}</span>
                </button>
              ))}
              <button
                type="button"
                aria-pressed={dueChoice === "custom"}
                onClick={() => setDueChoice("custom")}
                className={`flex h-[58px] flex-col items-center justify-center gap-[2px] rounded-xl bg-white text-[15px] ${dueChoice === "custom" ? "border-2 border-black" : "border border-[#DADADA]"}`}
              >
                <span className="font-semibold">직접 고르기</span>
                <span className="text-[13px] text-[#4A4A4A]">달력에서</span>
              </button>
            </div>
            {dueChoice === "custom" ? (
              <label className="flex flex-col gap-2">
                <span className="sr-only">새 마감 날짜와 시간</span>
                <input
                  type="datetime-local"
                  value={customDue}
                  onChange={(e) => setCustomDue(e.target.value)}
                  className="h-12 rounded-xl border border-[#DADADA] px-3 text-[15px]"
                />
              </label>
            ) : null}
          </fieldset>
          <button
            type="button"
            disabled={busy || !chosenIso}
            onClick={() => run(() => v2.admin.reassign(a.id, chosenIso))}
            className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
          >
            새 마감으로 다시 내기
          </button>
        </div>
      ) : null}

      {a.status === "resubmit" && a.kind !== "mock" ? (
        <div className="flex flex-col gap-[14px]">
          <div className="flex flex-col gap-[6px] rounded-xl bg-[#FFF2E8] p-4">
            <span className="text-[13px] font-semibold text-[#8F3200]">학생에게 남긴 말</span>
            <p className="m-0 text-[15px] leading-[1.6]">{a.teacher_memo}</p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => v2.admin.review(a.id, "confirm"))}
            className="h-11 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
          >
            요청 거두고 확인 완료
          </button>
        </div>
      ) : null}

      {a.status === "pending" ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[15px] leading-[1.65] text-[#333]">아직 마감 전이에요. 마감은 {shortDateTime(a.due_at)}예요.</p>
          <button type="button" disabled={busy} onClick={() => run(() => assignManage.teacherComplete(a.id))} className="h-11 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50">선생님이 완료 처리</button>
        </div>
      ) : null}

      {a.status === "late" ? (
        <button type="button" disabled={busy} onClick={() => run(() => assignManage.teacherComplete(a.id))} className="h-11 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50">선생님이 완료 처리</button>
      ) : null}

      {a.status === "done" ? (
        <div className="flex items-center gap-3">
          <HandBox state="checked" size={36} />
          <p className="m-0 text-[15px] leading-[1.65] text-[#333]">
            {a.teacher_completed_at ? "선생님이 직접 완료 처리했어요" : "확인을 마쳤어요"}{a.reviewed_at ? ` (${shortDateTime(a.reviewed_at)})` : ""}.
          </p>
          {a.teacher_completed_at ? <button type="button" disabled={busy} onClick={() => run(() => assignManage.undoTeacherComplete(a.id))} className="ml-auto h-10 rounded-lg border border-[#CFCFCF] px-3 text-[14px] font-semibold disabled:opacity-50">완료 처리 취소</button> : null}
        </div>
      ) : null}

      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}

      <dl className="m-0 mt-auto grid grid-cols-[1fr_auto] gap-y-[10px] border-t border-[#EDEDED] pt-[18px] text-[14px]">
        <dt className="text-[#4A4A4A]">최근 4주 제출률</dt>
        <dd className="m-0 font-semibold">{a.submit_rate_4w === null ? "기록 없음" : `${a.submit_rate_4w}%`}</dd>
        <dt className="text-[#4A4A4A]">보통 내는 때</dt>
        <dd className="m-0 font-semibold">{a.usual_timing ?? "기록 없음"}</dd>
      </dl>
    </>
  );
}
