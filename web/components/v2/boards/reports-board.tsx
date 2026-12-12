"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { v2, type Report, type ReportListItem } from "@/lib/v2/api";
import { monthRange, periodText, shortDateTime, weekRange, ymd } from "@/lib/v2/format";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { StatusIcon } from "@/components/v2/status-icon";
import { PenTextarea } from "@/components/v2/pen-textarea";
import { ReportView } from "@/components/v2/report-view";

const COLS = "grid-cols-[96px_minmax(0,2fr)_150px_130px]";

function PublishTag({ published }: { published: boolean }) {
  return published ? (
    <span className="inline-flex items-center gap-[7px] text-[14px] font-medium">
      <StatusIcon status="done" />
      보냄
    </span>
  ) : (
    <span className="inline-flex items-center gap-[7px] text-[14px] font-medium">
      <StatusIcon status="review" />
      보내기 전
    </span>
  );
}

/** Also embedded in the 학생 화면 with lockedStudent: no sidebar, only that student. */
export function ReportsBoard({ lockedStudent = null }: { lockedStudent?: number | null }) {
  const search = useSearchParams();
  const admin = useAdminSession();
  const [rows, setRows] = useState<ReportListItem[]>([]);
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [studentFilter, setStudentFilter] = useState<number | null>(lockedStudent ?? (Number(search.get("student")) || null));
  const [selId, setSelId] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await v2.admin.reportList();
      setRows(data);
      setSelId((cur) => (cur && data.some((r) => r.id === cur) ? cur : data.find((r) => !r.is_published)?.id ?? data[0]?.id ?? null));
    } catch (e) {
      setError(e instanceof Error ? e.message : "리포트를 불러오지 못했어요.");
    }
  }, []);

  useEffect(() => {
    if (!admin) return;
    load();
    (lockedStudent ? roster.picks(["active", "paused", "left"]).then((r) => r.filter((x) => x.id === lockedStudent)) : roster.picks()).then(setStudents).catch(() => undefined);
  }, [admin, load]);

  const visible = useMemo(() => rows.filter((r) => studentFilter === null || r.student_id === studentFilter), [rows, studentFilter]);
  const groups = [
    { key: "draft", label: "보내기 전", rows: visible.filter((r) => !r.is_published) },
    { key: "sent", label: "보낸 리포트", rows: visible.filter((r) => r.is_published) },
  ].filter((g) => g.rows.length);
  const drafts = visible.filter((r) => !r.is_published).length;

  const select = (id: number) => {
    if (id === selId) return;
    if (dirty && !window.confirm("저장하지 않은 내용이 있어요. 다른 리포트로 넘어갈까요?")) return;
    setDirty(false);
    setSelId(id);
  };

  if (!admin) return null;

  return (
    <div className={lockedStudent ? "flex min-w-0 flex-wrap" : "flex min-h-screen flex-wrap content-start md:content-stretch"}>
      {lockedStudent ? null : (
        <TeacherSidebar active="reports" students={students} studentFilter={studentFilter} onStudentFilter={setStudentFilter} />
      )}

      <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
        <div className="min-w-0 flex-[999_1_480px] px-4 pb-10 pt-[26px] md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-[6px]">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">리포트</h1>
              <p className="m-0 text-[15px] text-[#4A4A4A]">
                {drafts ? `보내기 전인 리포트가 ${drafts}개 있어요.` : "기간을 고르면 수업과 과제 기록이 자동으로 모여요."}
              </p>
            </div>
            <button type="button" onClick={() => setCreating(true)} className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
              리포트 만들기
            </button>
          </div>
          {error ? <p className="mt-3 text-[15px] text-[#B33F00]">{error}</p> : null}

          <div className="mt-6 overflow-x-auto">
            <div className="min-w-[560px]">
              <div className={`grid ${COLS} gap-4 border-t border-[#E6E6E6] px-3 pb-2 pt-[14px] text-[13px] font-semibold text-[#5C5C5C]`}>
                <span>학생</span>
                <span>리포트</span>
                <span>기간</span>
                <span>상태</span>
              </div>
              {groups.length === 0 ? (
                <p className="px-3 py-8 text-[15px] text-[#4A4A4A]">아직 만든 리포트가 없어요. 리포트 만들기로 첫 리포트를 만들어 보세요.</p>
              ) : null}
              {groups.map((g) => (
                <div key={g.key} className="mb-[10px]">
                  <h2 className="m-0 flex h-[38px] items-center gap-2 rounded-lg bg-[#F4F4F4] px-3 text-[14px] font-bold">
                    {g.label}
                    <span className="font-medium text-[#5C5C5C]">{g.rows.length}</span>
                  </h2>
                  {g.rows.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => select(r.id)}
                      aria-pressed={selId === r.id}
                      className={`grid w-full ${COLS} min-h-16 items-center gap-4 border-b border-[#EFEFEF] px-3 py-[14px] text-left text-[15px] ${selId === r.id ? "bg-[#FFF9DB]" : "bg-white hover:bg-[#FAFAFA]"}`}
                    >
                      <span className="font-semibold">{r.student_name}</span>
                      <span className="flex min-w-0 flex-col gap-[3px]">
                        <span className="truncate font-medium">{r.title}</span>
                        {r.published_at ? <span className="text-[13px] text-[#5C5C5C]">{shortDateTime(r.published_at)}에 보냄</span> : null}
                      </span>
                      <span className="text-[14px]">{periodText(r.period_start, r.period_end)}</span>
                      <span>
                        <PublishTag published={r.is_published} />
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        <aside aria-label="선택한 리포트" className="flex w-full min-w-0 md:w-auto md:min-w-[340px] md:max-w-[560px] flex-[1_1_480px] flex-col gap-5 border-t border-[#E8E8E8] px-4 md:border-l md:border-t-0 md:px-[26px] pb-8 pt-[26px]">
          {selId ? (
            <ReportEditor
              key={selId}
              reportId={selId}
              onDirty={setDirty}
              onSaved={load}
              onDeleted={() => {
                setSelId(null);
                load();
              }}
            />
          ) : (
            <p className="text-[15px] text-[#4A4A4A]">왼쪽에서 리포트를 고르면 여기에서 쓰고 보낼 수 있어요.</p>
          )}
        </aside>
      </main>

      {creating ? (
        <CreateReportDialog
          students={students}
          defaultStudent={studentFilter}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setDirty(false);
            setSelId(id);
            load();
          }}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ editor */

function ReportEditor({
  reportId,
  onDirty,
  onSaved,
  onDeleted,
}: {
  reportId: number;
  onDirty: (d: boolean) => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const [report, setReport] = useState<Report | null>(null);
  const [title, setTitle] = useState("");
  const [comment, setComment] = useState("");
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    v2.admin
      .report(reportId)
      .then((r) => {
        setReport(r);
        setTitle(r.title);
        setComment(r.teacher_comment ?? "");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "리포트를 불러오지 못했어요."));
  }, [reportId]);

  const isDirty = !!report && (title !== report.title || comment !== (report.teacher_comment ?? ""));
  useEffect(() => onDirty(isDirty), [isDirty, onDirty]);

  const save = async (publish?: boolean) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const r = await v2.admin.updateReport(reportId, {
        title: title.trim(),
        teacher_comment: comment,
        ...(publish === undefined ? {} : { is_published: publish }),
      });
      setReport(r);
      setTitle(r.title);
      setComment(r.teacher_comment ?? "");
      setNotice(publish === true ? "학생과 학부모 화면에 보냈어요." : publish === false ? "리포트를 내렸어요. 이제 학생과 학부모에게 안 보여요." : "저장했어요.");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!report || !window.confirm("이 리포트를 지울까요? 지운 리포트는 되돌릴 수 없어요.")) return;
    try {
      await v2.admin.deleteReport(reportId);
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "지우지 못했어요.");
    }
  };

  if (error && !report) return <p className="text-[15px] text-[#B33F00]">{error}</p>;
  if (!report) return null;

  const preview: Report = { ...report, title: title || report.title, teacher_comment: comment.trim() || null };

  return (
    <>
      <div className="flex flex-col gap-2">
        <span className="text-[14px] text-[#4A4A4A]">
          {report.student_name}, {periodText(report.period_start, report.period_end)}
        </span>
        <h2 className="m-0 text-[21px] font-bold leading-[1.4] tracking-[-0.025em]">{report.title}</h2>
        <PublishTag published={report.is_published} />
      </div>

      <div role="tablist" className="flex gap-1 border-b border-[#E6E6E6]">
        {(
          [
            ["write", "리포트 쓰기"],
            ["preview", "학부모 화면 미리보기"],
          ] as ["write" | "preview", string][]
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`h-11 flex-none px-3 text-[15px] ${tab === k ? "font-bold shadow-[inset_0_-2px_0_#000]" : "text-[#4A4A4A]"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "write" ? (
        <div className="flex flex-col gap-6">
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">제목</span>
            <input
              value={title}
              onChange={(e) => {
                setNotice("");
                setTitle(e.target.value);
              }}
              className="h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black"
            />
          </label>

          <div className="flex flex-col gap-2">
            <label htmlFor="report-comment" className="text-[15px] font-semibold">
              림쌤 한마디
            </label>
            <PenTextarea
              id="report-comment"
              value={comment}
              onChange={(v) => {
                setNotice("");
                setComment(v);
              }}
              rows={5}
              placeholder="이번 기간에 달라진 점, 집에서 같이 봐 주시면 좋을 점"
            />
          </div>

          <div className="flex flex-col gap-3 rounded-xl bg-[#F6F6F6] p-4">
            <span className="text-[15px] font-semibold">자동으로 모인 기록</span>
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[15px] text-[#333]">
              <li>수업 {report.summary.lessons}번, 피드백을 보낸 수업 {report.lessons.filter((l) => l.good || l.fix).length}번</li>
              <li>
                과제 {report.summary.assignments}개 중 제때 {report.summary.on_time}개
                {report.summary.teacher_completed ? `, 선생님 완료 ${report.summary.teacher_completed}개` : ""}
                {report.summary.missing ? `, 안 냄 ${report.summary.missing}개` : ""}
                {report.summary.late ? `, 늦게 냄 ${report.summary.late}개` : ""}
              </li>
              {report.summary.avg_understanding ? <li>평균 이해도 {report.summary.avg_understanding.toFixed(1)}</li> : null}
            </ul>
            <span className="text-[13px] text-[#4A4A4A]">학생에게 보내기 전인 피드백과 나만 보는 메모는 리포트에 들어가지 않아요.</span>
          </div>

          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              {report.is_published ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => save(false)}
                    className="h-12 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
                  >
                    보낸 리포트 내리기
                  </button>
                  <button
                    type="button"
                    disabled={busy || !isDirty || !title.trim()}
                    onClick={() => save()}
                    className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
                  >
                    고친 내용 저장
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy || !isDirty || !title.trim()}
                    onClick={() => save()}
                    className="h-12 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
                  >
                    임시 저장
                  </button>
                  <button
                    type="button"
                    disabled={busy || !title.trim()}
                    onClick={() => save(true)}
                    className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
                  >
                    학생·학부모에게 보내기
                  </button>
                </>
              )}
            </div>
            <p className="m-0 min-h-[22px] text-[14px] text-[#4A4A4A]" aria-live="polite">
              {error ? <span className="text-[#B33F00]">{error}</span> : notice || (isDirty ? "저장하지 않은 내용이 있어요." : "")}
            </p>
          </div>

          <ParentLinkBox studentId={report.student_id} studentName={report.student_name} />

          <button type="button" onClick={remove} className="h-11 self-start text-[14px] font-semibold text-[#B33F00] underline underline-offset-4">
            이 리포트 지우기
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[14px] text-[#4A4A4A]">
            {report.is_published ? "학부모 화면에 지금 이렇게 보여요." : "보내면 학부모 화면에 이렇게 보여요."}
          </p>
          <div className="rounded-[20px] border border-[#E6E6E6] px-5 py-6">
            <ReportView report={preview} audience="parent" />
          </div>
        </div>
      )}
    </>
  );
}

function ParentLinkBox({ studentId, studentName }: { studentId: number; studentName: string }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    v2.admin
      .parentLink(studentId)
      .then((l) => setToken(l.token))
      .catch(() => setToken(null));
  }, [studentId]);

  const url = token ? `${typeof window !== "undefined" ? window.location.origin : ""}/v2/parent/${token}` : "";

  const issue = async () => {
    if (token && !window.confirm("새 링크를 만들면 지금 링크는 더 이상 열리지 않아요. 새로 만들까요?")) return;
    setBusy(true);
    try {
      const l = await v2.admin.issueParentLink(studentId);
      setToken(l.token);
      setCopied(false);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 border-t border-[#EDEDED] pt-5">
      <h3 className="m-0 text-[17px] font-bold">{studentName} 학부모 링크</h3>
      <p className="m-0 text-[14px] leading-[1.55] text-[#4A4A4A]">
        로그인 없이 보낸 리포트만 볼 수 있는 링크예요. 카카오톡으로 보내 드리면 돼요.
      </p>
      {token === undefined ? null : token ? (
        <>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={url}
              aria-label="학부모 링크"
              onFocus={(e) => e.currentTarget.select()}
              className="h-11 min-w-0 flex-1 rounded-[10px] border border-[#DADADA] bg-[#FAFAFA] px-3 text-[14px] outline-none"
            />
            <button type="button" onClick={copy} className="h-11 flex-none rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white">
              {copied ? "복사했어요" : "복사"}
            </button>
          </div>
          <button type="button" disabled={busy} onClick={issue} className="h-9 self-start text-[13px] text-[#4A4A4A] underline underline-offset-4">
            링크 새로 만들기 (지금 링크는 막혀요)
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={issue}
          className="h-11 self-start rounded-[10px] border border-[#CFCFCF] bg-white px-4 text-[14px] font-semibold disabled:opacity-50"
        >
          학부모 링크 만들기
        </button>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ create */

function CreateReportDialog({
  students,
  defaultStudent,
  onClose,
  onCreated,
}: {
  students: AdminStudentSummary[];
  defaultStudent: number | null;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const today = ymd(new Date());
  const presets: { k: string; label: string; range: [string, string] }[] = [
    { k: "lastWeek", label: "지난주", range: weekRange(today, -1) },
    { k: "thisWeek", label: "이번 주", range: weekRange(today) },
    { k: "lastMonth", label: "지난달", range: monthRange(today, -1) },
    { k: "thisMonth", label: "이번 달", range: monthRange(today) },
  ];
  const [studentId, setStudentId] = useState<number | "">(defaultStudent ?? students[0]?.id ?? "");
  const [preset, setPreset] = useState("lastWeek");
  const [start, setStart] = useState(presets[0].range[0]);
  const [end, setEnd] = useState(presets[0].range[1]);
  const [title, setTitle] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const pick = (k: string) => {
    setPreset(k);
    const p = presets.find((x) => x.k === k);
    if (p) {
      setStart(p.range[0]);
      setEnd(p.range[1]);
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (studentId === "") return;
    setErr("");
    setSaving(true);
    try {
      const r = await v2.admin.createReport({ student_id: studentId, period_start: start, period_end: end, title: title.trim() || undefined });
      onCreated(r.id);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "리포트를 만들지 못했어요.");
    } finally {
      setSaving(false);
    }
  };

  const field = "h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <form
        onSubmit={onSubmit}
        onClick={(e) => e.stopPropagation()}
        aria-labelledby="create-report-title"
        className="flex w-full max-w-[460px] flex-col gap-5 rounded-2xl bg-white p-6"
      >
        <h2 id="create-report-title" className="m-0 text-[21px] font-bold">
          리포트 만들기
        </h2>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">학생</span>
          <select className={field} value={studentId} onChange={(e) => setStudentId(e.target.value ? Number(e.target.value) : "")}>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.grade})
              </option>
            ))}
          </select>
        </label>
        <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
          <legend className="mb-2 p-0 text-[15px] font-semibold">기간</legend>
          <div className="flex flex-wrap gap-2">
            {[...presets.map((p) => ({ k: p.k, label: p.label })), { k: "custom", label: "직접 고르기" }].map((p) => (
              <button
                key={p.k}
                type="button"
                aria-pressed={preset === p.k}
                onClick={() => pick(p.k)}
                className={`h-10 rounded-full px-4 text-[15px] ${preset === p.k ? "bg-black font-semibold text-white" : "border border-[#D9D9D9] bg-white"}`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {preset === "custom" ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-2">
                <span className="text-[14px] text-[#4A4A4A]">시작</span>
                <input type="date" className={field} value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
              <label className="flex flex-col gap-2">
                <span className="text-[14px] text-[#4A4A4A]">끝</span>
                <input type="date" className={field} value={end} onChange={(e) => setEnd(e.target.value)} />
              </label>
            </div>
          ) : (
            <p className="m-0 text-[15px]">{periodText(start, end)}</p>
          )}
        </fieldset>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">
            제목 <span className="font-normal text-[#4A4A4A]">비워 두면 기간으로 정해져요</span>
          </span>
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="11월 둘째 주 리포트" />
        </label>
        {err ? <p className="m-0 text-[15px] text-[#B33F00]">{err}</p> : null}
        <div className="mt-1 grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="h-12 rounded-xl bg-[#F0F0F0] text-[15px] font-semibold">
            닫기
          </button>
          <button type="submit" disabled={saving || studentId === ""} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
            {saving ? "모으는 중" : "기록 모으기"}
          </button>
        </div>
      </form>
    </div>
  );
}
