"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import type { StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { v2, type AdminLessonDetail, type FeedbackInput } from "@/lib/v2/api";
import { kst, longDateTime, shortDateTime, ymd } from "@/lib/v2/format";
import { StatusTag } from "@/components/v2/status-icon";
import { CreateAssignmentDialog } from "@/components/v2/create-assignment-dialog";
import { FeedbackNote } from "@/components/v2/feedback-note";
import { PenTextarea } from "@/components/v2/pen-textarea";
import { LessonAiPanel } from "@/components/v2/lesson-ai-panel";
import type { AssignmentPreset } from "@/components/v2/create-assignment-dialog";
import { HandArrow, HandCircle, HandStar, HandX } from "@/components/v2/hand";
import { ResponsiveDialog } from "@/components/v2/responsive-dialog";

export const SUBJECTS = ["수학Ⅰ", "수학Ⅱ", "미적분", "확률과 통계", "기하", "공통수학", "내신 대비"];

export function subjectLine(r: { subject: string; session_no: number | null }) {
  return [r.subject, r.session_no ? `${r.session_no}회차` : null].filter(Boolean).join(", ");
}

/* ------------------------------------------------------------------ editor */

type Tab = "feedback" | "preview" | "info";

function emptyForm(): FeedbackInput {
  return { understanding: null, good: "", fix: "", wrong_items: [], wrong_note: "", next_prep: "", private_memo: "", is_published: false };
}

function formFrom(d: AdminLessonDetail): FeedbackInput {
  const f = d.feedback;
  if (!f) return emptyForm();
  return {
    understanding: f.understanding,
    good: f.good ?? "",
    fix: f.fix ?? "",
    wrong_items: f.wrong_items,
    wrong_note: f.wrong_note ?? "",
    next_prep: f.next_prep ?? "",
    private_memo: f.private_memo ?? "",
    is_published: f.is_published,
  };
}

export function LessonEditor({
  lessonId,
  students,
  onDirty,
  onSaved,
  onDeleted,
}: {
  lessonId: number;
  students: AdminStudentSummary[];
  onDirty: (d: boolean) => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const [detail, setDetail] = useState<AdminLessonDetail | null>(null);
  const [form, setForm] = useState<FeedbackInput>(emptyForm());
  const [saved, setSaved] = useState<FeedbackInput>(emptyForm());
  const [wrongText, setWrongText] = useState("");
  const [tab, setTab] = useState<Tab>("feedback");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [assigning, setAssigning] = useState(false);
  const [preset, setPreset] = useState<AssignmentPreset | undefined>(undefined);

  const fetchDetail = useCallback(async () => {
    const d = await v2.admin.lessonDetail(lessonId);
    setDetail(d);
    const f = formFrom(d);
    setForm(f);
    setSaved(f);
    setWrongText(f.wrong_items.join(", "));
  }, [lessonId]);

  useEffect(() => {
    fetchDetail().catch((e) => setError(e instanceof Error ? e.message : "수업을 불러오지 못했어요."));
  }, [fetchDetail]);

  const current: FeedbackInput = { ...form, wrong_items: wrongText.split(/[,\s]+/).filter(Boolean) };
  const isDirty = JSON.stringify({ ...current, is_published: false }) !== JSON.stringify({ ...saved, is_published: false });
  useEffect(() => onDirty(isDirty), [isDirty, onDirty]);

  const set = <K extends keyof FeedbackInput>(k: K, v: FeedbackInput[K]) => {
    setNotice("");
    setForm((f) => ({ ...f, [k]: v }));
  };

  const save = async (publish: boolean) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await v2.admin.saveFeedback(lessonId, { ...current, is_published: publish });
      await fetchDetail();
      setNotice(publish ? "학생 화면에 보냈어요." : "임시 저장했어요. 학생에게는 아직 안 보여요.");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  if (error && !detail) return <p className="text-[15px] text-[#B33F00]">{error}</p>;
  if (!detail) return null;

  const published = detail.feedback?.is_published ?? false;
  const hasAny = Boolean(current.understanding || current.good || current.fix || current.wrong_items.length || current.next_prep);

  return (
    <>
      <div className="flex flex-col gap-2">
        <span className="text-[14px] text-[#4A4A4A]">
          {detail.student_name}, {longDateTime(detail.starts_at)}
        </span>
        <h2 className="m-0 text-[21px] font-bold leading-[1.4] tracking-[-0.025em]">{detail.title}</h2>
        <span className="text-[14px] text-[#4A4A4A]">{subjectLine(detail)}</span>
      </div>

      <div role="tablist" className="flex gap-1 border-b border-[#E6E6E6]">
        {(
          [
            ["feedback", "피드백 쓰기"],
            ["preview", "학생 화면 미리보기"],
            ["info", "수업 정보"],
          ] as [Tab, string][]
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

      {tab === "feedback" ? (
        <div className="flex flex-col gap-[22px]">
          <LessonAiPanel
            lessonId={lessonId}
            topics={detail.topics ?? ""}
            current={{
              good: form.good,
              fix: form.fix,
              next_prep: form.next_prep,
              private_memo: form.private_memo,
              wrong_items: wrongText,
            }}
            onApply={(field, value) => {
              if (field === "wrong_items") {
                setNotice("");
                setWrongText(value);
              } else set(field, value);
            }}
            onTopicsSaved={(t) => setDetail({ ...detail, topics: t })}
            onAssign={(p) => {
              setPreset(p);
              setAssigning(true);
            }}
          />
          <fieldset className="m-0 flex items-center justify-between border-0 p-0">
            <legend className="float-left p-0 text-[15px] font-semibold">이해도</legend>
            <span className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-label={`이해도 ${n}점`}
                  aria-pressed={form.understanding === n}
                  onClick={() => set("understanding", form.understanding === n ? null : n)}
                  className="flex h-10 w-9 items-center justify-center"
                >
                  <HandStar size={28} filled={(form.understanding ?? 0) >= n} rotate={[0, -6, 4, -3, 7][n - 1]} />
                </button>
              ))}
            </span>
          </fieldset>

          <Field id="fb-good" icon={<HandCircle />} label="잘한 점">
            <PenTextarea id="fb-good" value={form.good} onChange={(v) => set("good", v)} placeholder="오늘 확실히 늘었던 것" />
          </Field>
          <Field id="fb-fix" icon={<HandX />} label="고칠 점">
            <PenTextarea id="fb-fix" value={form.fix} onChange={(v) => set("fix", v)} rows={4} placeholder="반복된 실수와 고치는 방법" />
          </Field>

          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-3">
            <label className="flex flex-col gap-2">
              <span className="text-[15px] font-semibold">틀린 문항</span>
              <input
                value={wrongText}
                onChange={(e) => {
                  setNotice("");
                  setWrongText(e.target.value);
                }}
                placeholder="4, 9, 13"
                className="h-11 rounded-[10px] border border-[#DADADA] px-3 text-[15px] outline-none focus:border-black"
              />
            </label>
            <label className="flex flex-col gap-2">
              <span className="text-[15px] font-semibold">어디서 다시 풀까요</span>
              <input
                value={form.wrong_note}
                onChange={(e) => set("wrong_note", e.target.value)}
                placeholder="FIX 07에 들어 있어요"
                className="h-11 rounded-[10px] border border-[#DADADA] px-3 text-[15px] outline-none focus:border-black"
              />
            </label>
          </div>

          <Field id="fb-next" icon={<HandArrow />} label="다음 수업 준비">
            <PenTextarea id="fb-next" value={form.next_prep} onChange={(v) => set("next_prep", v)} rows={2} placeholder="다음 시간 전에 해 오면 좋은 것" />
          </Field>

          <label className="flex flex-col gap-2 rounded-xl bg-[#F6F6F6] p-4">
            <span className="text-[15px] font-semibold">
              나만 보는 메모 <span className="font-normal text-[#4A4A4A]">학생과 학부모에게는 안 보여요</span>
            </span>
            <textarea
              rows={2}
              value={form.private_memo}
              onChange={(e) => set("private_memo", e.target.value)}
              className="resize-y rounded-[10px] border border-[#DADADA] bg-white p-3 text-[15px] leading-[1.6] outline-none focus:border-black"
            />
          </label>

          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy || (!isDirty && !published)}
                onClick={() => save(false)}
                className="h-12 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
              >
                {published ? "학생 화면에서 내리기" : "임시 저장"}
              </button>
              <button
                type="button"
                disabled={busy || !hasAny || (published && !isDirty)}
                onClick={() => save(true)}
                className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
              >
                {published ? "고친 내용 보내기" : "학생에게 보내기"}
              </button>
            </div>
            <p className="m-0 min-h-[22px] text-[14px] text-[#4A4A4A]" aria-live="polite">
              {error ? <span className="text-[#B33F00]">{error}</span> : notice || (isDirty ? "저장하지 않은 내용이 있어요." : "")}
            </p>
          </div>
        </div>
      ) : null}

      {tab === "preview" ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[14px] text-[#4A4A4A]">
            {published ? "학생 화면에 지금 이렇게 보여요." : "보내면 학생 화면에 이렇게 보여요."} 나만 보는 메모는 빠져요.
          </p>
          <div className="mx-auto w-full max-w-[390px] rounded-[20px] border border-[#E6E6E6] p-4">
            <h3 className="m-0 mb-[14px] text-[19px] font-bold tracking-[-0.02em]">림쌤 피드백</h3>
            {hasAny ? <FeedbackNote fb={{ ...current, wrong_note: current.wrong_note || null }} /> : <p className="m-0 text-[15px] text-[#4A4A4A]">아직 쓴 내용이 없어요.</p>}
          </div>
        </div>
      ) : null}

      {tab === "info" ? (
        <LessonInfo
          detail={detail}
          onSaved={(d) => {
            setDetail(d);
            onSaved();
          }}
          onDeleted={onDeleted}
          onAssign={() => setAssigning(true)}
        />
      ) : null}

      {assigning ? (
        <CreateAssignmentDialog
          students={students}
          defaultStudent={detail.student_id}
          defaultLesson={detail.id}
          preset={preset}
          onClose={() => {
            setAssigning(false);
            setPreset(undefined);
          }}
          onCreated={() => {
            setAssigning(false);
            setPreset(undefined);
            fetchDetail();
            onSaved();
          }}
        />
      ) : null}
    </>
  );
}

function Field({ id, icon, label, children }: { id: string; icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="flex items-center gap-2 text-[15px] font-semibold">
        {icon}
        {label}
      </label>
      {children}
    </div>
  );
}

function hhmm(iso: string) {
  const p = kst(iso);
  return `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
}

function LessonInfo({
  detail,
  onSaved,
  onDeleted,
  onAssign,
}: {
  detail: AdminLessonDetail;
  onSaved: (d: AdminLessonDetail) => void;
  onDeleted: () => void;
  onAssign: () => void;
}) {
  const [title, setTitle] = useState(detail.title);
  const [subject, setSubject] = useState(detail.subject);
  const [session, setSession] = useState(detail.session_no ? String(detail.session_no) : "");
  const [date, setDate] = useState(ymd(detail.starts_at));
  const [start, setStart] = useState(hhmm(detail.starts_at));
  const [end, setEnd] = useState(hhmm(detail.ends_at));
  const [topics, setTopics] = useState(detail.topics ?? "");
  const [materials, setMaterials] = useState(detail.materials ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErr("");
    setMsg("");
    setBusy(true);
    try {
      const d = await v2.admin.updateLesson(detail.id, {
        title: title.trim(),
        subject: subject.trim(),
        session_no: session ? Number(session) : null,
        starts_at: `${date}T${start}:00+09:00`,
        ends_at: `${date}T${end}:00+09:00`,
        topics: topics.trim(),
        materials: materials.trim(),
      });
      onSaved(d);
      setMsg("수업 정보를 고쳤어요.");
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`${longDateTime(detail.starts_at)} 수업을 지울까요? 지운 수업은 되돌릴 수 없어요.`)) return;
    setErr("");
    try {
      await v2.admin.deleteLesson(detail.id);
      onDeleted();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "지우지 못했어요.");
    }
  };

  const field = "h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  return (
    <div className="flex flex-col gap-7">
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <LessonFields
          {...{ title, setTitle, subject, setSubject, session, setSession, date, setDate, start, setStart, end, setEnd, topics, setTopics, materials, setMaterials }}
          field={field}
        />
        <button type="submit" disabled={busy} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
          수업 정보 저장
        </button>
        <p className="m-0 min-h-[22px] text-[14px]" aria-live="polite">
          {err ? <span className="text-[#B33F00]">{err}</span> : <span className="text-[#4A4A4A]">{msg}</span>}
        </p>
      </form>

      <section className="flex flex-col gap-3 border-t border-[#EDEDED] pt-5">
        <div className="flex items-center justify-between">
          <h3 className="m-0 text-[17px] font-bold">이 수업의 과제</h3>
          <button type="button" onClick={onAssign} className="h-9 rounded-lg border border-[#CFCFCF] px-3 text-[14px] font-semibold">
            과제 내기
          </button>
        </div>
        {detail.assignments.length ? (
          <ul className="m-0 list-none p-0">
            {detail.assignments.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 border-b border-[#EFEFEF] py-3">
                <span className="flex min-w-0 flex-col gap-[2px]">
                  <span className="truncate text-[15px] font-medium">{a.title}</span>
                  <span className="text-[13px] text-[#5C5C5C]">{shortDateTime(a.due_at)} 마감</span>
                </span>
                <StatusTag status={a.status} lateDays={a.late_days} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-[14px] text-[#4A4A4A]">아직 낸 과제가 없어요.</p>
        )}
      </section>

      {detail.assignments.length === 0 ? (
        <button type="button" onClick={remove} className="h-11 self-start text-[14px] font-semibold text-[#B33F00] underline underline-offset-4">
          이 수업 지우기
        </button>
      ) : null}
    </div>
  );
}

type FieldState = {
  title: string;
  setTitle: (v: string) => void;
  subject: string;
  setSubject: (v: string) => void;
  session: string;
  setSession: (v: string) => void;
  date: string;
  setDate: (v: string) => void;
  start: string;
  setStart: (v: string) => void;
  end: string;
  setEnd: (v: string) => void;
  topics: string;
  setTopics: (v: string) => void;
  materials: string;
  setMaterials: (v: string) => void;
  field: string;
  sessionHint?: string;
};

function LessonFields(p: FieldState) {
  return (
    <>
      <label className="flex flex-col gap-2">
        <span className="text-[15px] font-semibold">수업 제목</span>
        <input className={p.field} value={p.title} onChange={(e) => p.setTitle(e.target.value)} placeholder="삼각함수의 그래프" required />
      </label>
      <div className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-3">
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">과목</span>
          <input className={p.field} value={p.subject} onChange={(e) => p.setSubject(e.target.value)} list="v2-subjects" required />
          <datalist id="v2-subjects">
            {SUBJECTS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">회차</span>
          <input
            className={p.field}
            inputMode="numeric"
            value={p.session}
            onChange={(e) => p.setSession(e.target.value.replace(/\D/g, ""))}
            placeholder={p.sessionHint ?? ""}
          />
        </label>
      </div>
      <label className="flex flex-col gap-2">
        <span className="text-[15px] font-semibold">날짜</span>
        <input type="date" className={p.field} value={p.date} onChange={(e) => p.setDate(e.target.value)} required />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">시작</span>
          <input type="time" className={p.field} value={p.start} onChange={(e) => p.setStart(e.target.value)} required />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">끝</span>
          <input type="time" className={p.field} value={p.end} onChange={(e) => p.setEnd(e.target.value)} required />
        </label>
      </div>
      <label className="flex flex-col gap-2">
        <span className="text-[15px] font-semibold">배운 내용</span>
        <input className={p.field} value={p.topics} onChange={(e) => p.setTopics(e.target.value)} placeholder="평행이동과 대칭, 주기와 최댓값" />
      </label>
      <label className="flex flex-col gap-2">
        <span className="text-[15px] font-semibold">자료</span>
        <input className={p.field} value={p.materials} onChange={(e) => p.setMaterials(e.target.value)} placeholder="PATCH 05, 수능특강 38–41쪽" />
      </label>
    </>
  );
}

/* ------------------------------------------------------------------ create */

export function CreateLessonDialog({
  students,
  defaultStudent,
  onClose,
  onCreated,
}: {
  students: AdminStudentSummary[];
  defaultStudent: number | null;
  onClose: () => void;
  onCreated: (firstId: number) => void;
}) {
  const [studentId, setStudentId] = useState<number | "">(defaultStudent ?? students[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [subject, setSubject] = useState("수학Ⅰ");
  const [session, setSession] = useState("");
  const [nextNo, setNextNo] = useState<number | null>(null);
  const [date, setDate] = useState(ymd(new Date()));
  const [start, setStart] = useState("18:00");
  const [end, setEnd] = useState("20:00");
  const [topics, setTopics] = useState("");
  const [materials, setMaterials] = useState("");
  const [repeat, setRepeat] = useState(0);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (studentId === "") return;
    v2.admin
      .lessons(studentId)
      .then((ls) => {
        const max = ls.reduce((m, l) => Math.max(m, l.session_no ?? 0), 0);
        setNextNo(max + 1);
        if (ls[0]) setSubject(ls[0].subject);
      })
      .catch(() => setNextNo(null));
  }, [studentId]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (studentId === "") return;
    setErr("");
    setSaving(true);
    try {
      const created = await v2.admin.createLesson({
        student_id: studentId,
        title: title.trim(),
        subject: subject.trim(),
        session_no: session ? Number(session) : null,
        starts_at: `${date}T${start}:00+09:00`,
        ends_at: `${date}T${end}:00+09:00`,
        topics: topics.trim() || undefined,
        materials: materials.trim() || undefined,
        repeat_weeks: repeat,
      });
      onCreated(created[0].id);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "수업을 추가하지 못했어요.");
    } finally {
      setSaving(false);
    }
  };

  const field = "h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  return (
    <ResponsiveDialog labelledBy="create-lesson-title" onClose={onClose} className="!max-w-[500px]">
      <form
        onSubmit={onSubmit}
        aria-labelledby="create-lesson-title"
        className="flex w-full flex-col gap-4"
      >
        <h2 id="create-lesson-title" className="m-0 text-[21px] font-bold">
          수업 추가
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
        <LessonFields
          {...{ title, setTitle, subject, setSubject, session, setSession, date, setDate, start, setStart, end, setEnd, topics, setTopics, materials, setMaterials }}
          field={field}
          sessionHint={nextNo ? `비우면 ${nextNo}회차` : "비우면 자동"}
        />
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">같은 시간에 반복</span>
          <select className={field} value={repeat} onChange={(e) => setRepeat(Number(e.target.value))}>
            <option value={0}>이번 한 번만</option>
            <option value={3}>4주 동안 매주</option>
            <option value={7}>8주 동안 매주</option>
            <option value={11}>12주 동안 매주</option>
          </select>
        </label>
        {err ? <p className="m-0 text-[15px] text-[#B33F00]">{err}</p> : null}
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} className="h-12 rounded-xl bg-[#F0F0F0] text-[15px] font-semibold">
            닫기
          </button>
          <button
            type="submit"
            disabled={saving || !title.trim() || studentId === ""}
            className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
          >
            {saving ? "추가하는 중" : repeat ? `${repeat + 1}번 추가하기` : "수업 추가"}
          </button>
        </div>
      </form>
    </ResponsiveDialog>
  );
}
