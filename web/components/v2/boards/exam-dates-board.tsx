"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { dday, type ExamDate, type ExamKind } from "@/lib/v2/api";
import { dayOfDate, weekdayName, ymd } from "@/lib/v2/format";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";

const KINDS: { key: ExamKind; label: string }[] = [
  { key: "naesin", label: "내신" },
  { key: "suneung", label: "수능" },
  { key: "mock", label: "모의고사" },
  { key: "etc", label: "기타" },
];
const PRESETS = ["1학기 중간고사", "1학기 기말고사", "2학기 중간고사", "2학기 기말고사"];

function range(e: ExamDate): string {
  const a = dayOfDate(e.date);
  const s = `${e.date.slice(0, 4)}. ${a.m}. ${a.d}. (${weekdayName(a.wd)})`;
  if (!e.end_date) return s;
  const b = dayOfDate(e.end_date);
  return `${s}–${b.m === a.m ? "" : `${b.m}. `}${b.d}. (${weekdayName(b.wd)})`;
}

function left(e: ExamDate): string {
  if (e.phase === "during") return `진행 중, ${e.day_no}일째`;
  if (e.phase === "over") return "끝남";
  return e.days_left === 0 ? "오늘" : `D-${e.days_left}`;
}

type Form = { id: number | null; student_id: number | ""; kind: ExamKind; title: string; date: string; end_date: string; memo: string };

/** Also embedded in the 학생 화면 with lockedStudent: no sidebar, only that student. */
export function ExamDatesBoard({ lockedStudent = null }: { lockedStudent?: number | null }) {
  const search = useSearchParams();
  const admin = useAdminSession();
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [studentFilter, setStudentFilter] = useState<number | null>(lockedStudent ?? (Number(search.get("student")) || null));
  const [rows, setRows] = useState<ExamDate[] | null>(null);
  const [past, setPast] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [sunDate, setSunDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(() => {
    dday
      .list(studentFilter, past)
      .then(setRows)
      .catch((e) => setError(e instanceof Error ? e.message : "시험일을 불러오지 못했어요."));
  }, [studentFilter, past]);

  useEffect(() => {
    if (!admin) return;
    (lockedStudent ? roster.picks(["active", "paused", "left"]).then((r) => r.filter((x) => x.id === lockedStudent)) : roster.picks()).then(setStudents).catch(() => undefined);
  }, [admin]);
  useEffect(() => {
    if (admin) load();
  }, [admin, load]);

  const names = useMemo(() => Object.fromEntries(students.map((s) => [s.id, s.name])), [students]);
  const groups = useMemo(() => {
    const by: Record<number, ExamDate[]> = {};
    (rows ?? []).forEach((r) => (by[r.student_id] ||= []).push(r));
    return Object.entries(by).map(([sid, list]) => ({ sid: Number(sid), list }));
  }, [rows]);

  const blank = (): Form => ({
    id: null,
    student_id: studentFilter ?? students[0]?.id ?? "",
    kind: "naesin",
    title: "",
    date: ymd(new Date()),
    end_date: "",
    memo: "",
  });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form || form.student_id === "") return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const body = {
        title: form.title.trim(),
        kind: form.kind,
        date: form.date,
        end_date: form.end_date || null,
        memo: form.memo.trim() || null,
      };
      if (form.id) await dday.update(form.id, body);
      else await dday.add({ student_id: form.student_id, ...body });
      setNotice(form.id ? "고쳤어요." : `${names[form.student_id] ?? "학생"} 시험일을 넣었어요. 학생 홈 D-DAY에 바로 보여요.`);
      setForm(null);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (e: ExamDate) => {
    if (!window.confirm(`${e.title}을 지울까요?`)) return;
    setBusy(true);
    try {
      await dday.remove(e.id);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "지우지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const bulk = async () => {
    if (!sunDate) return;
    setBusy(true);
    setError("");
    try {
      const r = await dday.suneung(sunDate);
      setNotice(`수능 날짜를 ${r.added}명에게 넣었어요.${r.skipped ? ` ${r.skipped}명은 이미 있어서 건너뛰었어요.` : ""}`);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "넣지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  if (!admin) return null;
  const field = "h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const seg = (on: boolean) => `h-10 rounded-[10px] px-3 text-[14px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`;

  return (
    <div className={lockedStudent ? "flex min-w-0 flex-wrap" : "flex min-h-screen flex-wrap content-start md:content-stretch"}>
      {lockedStudent ? null : (
        <TeacherSidebar active="exams" students={students} studentFilter={studentFilter} onStudentFilter={setStudentFilter} />
      )}
      <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
        <div className="min-w-0 flex-[999_1_520px] px-4 pb-10 pt-[26px] md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-[6px]">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">시험일</h1>
              <p className="m-0 text-[15px] text-[#4A4A4A]">여기에 넣은 날짜로 학생 홈 D-DAY가 서울 시간에 맞춰 줄어요.</p>
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-[14px]">
                <input type="checkbox" checked={past} onChange={(e) => setPast(e.target.checked)} className="h-4 w-4 accent-black" />
                끝난 시험도 보기
              </label>
              <button type="button" onClick={() => setForm(blank())} className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white">
                시험일 넣기
              </button>
            </div>
          </div>
          <p className="m-0 mt-3 min-h-[22px] text-[15px]" aria-live="polite">
            {error ? <span className="text-[#B33F00]">{error}</span> : notice ? <span className="text-[#1E8E4E]">{notice}</span> : null}
          </p>

          {form ? (
            <form onSubmit={save} className="mt-3 flex max-w-[640px] flex-col gap-4 rounded-2xl border border-[#E0E0E0] p-5" aria-label="시험일">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">학생</span>
                  <select
                    className={field}
                    value={form.student_id}
                    disabled={!!form.id}
                    onChange={(e) => setForm({ ...form, student_id: e.target.value ? Number(e.target.value) : "" })}
                  >
                    {students.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.grade})
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                  <legend className="mb-2 p-0 text-[14px] font-semibold">종류</legend>
                  <div className="flex flex-wrap gap-[6px]">
                    {KINDS.map((k) => (
                      <button key={k.key} type="button" aria-pressed={form.kind === k.key} onClick={() => setForm({ ...form, kind: k.key })} className={seg(form.kind === k.key)}>
                        {k.label}
                      </button>
                    ))}
                  </div>
                </fieldset>
              </div>
              <label className="flex flex-col gap-2">
                <span className="text-[14px] font-semibold">시험 이름</span>
                <input className={field} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="2학기 기말고사" required />
                {form.kind === "naesin" ? (
                  <span className="flex flex-wrap gap-x-4 gap-y-1">
                    {PRESETS.map((p) => (
                      <button key={p} type="button" onClick={() => setForm({ ...form, title: p })} className="h-8 text-[13px] text-[#333] underline underline-offset-4">
                        {p}
                      </button>
                    ))}
                  </span>
                ) : null}
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">시작하는 날</span>
                  <input className={field} type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
                </label>
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">끝나는 날 (여러 날이면)</span>
                  <input className={field} type="date" value={form.end_date} min={form.date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} />
                </label>
              </div>
              <label className="flex flex-col gap-2">
                <span className="text-[14px] font-semibold">메모</span>
                <input className={field} value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} placeholder="수학은 둘째 날" />
              </label>
              <div className="flex gap-2">
                <button type="submit" disabled={busy || !form.title.trim()} className="h-11 rounded-xl bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-50">
                  {form.id ? "고친 내용 저장" : "넣기"}
                </button>
                <button type="button" onClick={() => setForm(null)} className="h-11 rounded-xl bg-[#F0F0F0] px-5 text-[15px] font-semibold">
                  닫기
                </button>
              </div>
            </form>
          ) : null}

          <div className="mt-6 flex flex-col gap-6">
            {rows && !rows.length ? <p className="text-[15px] text-[#4A4A4A]">{past ? "넣은 시험일이 없어요." : "다가오는 시험이 없어요."}</p> : null}
            {groups.map((g) => (
              <section key={g.sid} className="flex flex-col">
                {studentFilter === null ? <h2 className="m-0 pb-2 text-[17px] font-bold">{names[g.sid] ?? "학생"}</h2> : null}
                <ul className="m-0 list-none border-t border-[#E6E6E6] p-0">
                  {g.list.map((e) => (
                    <li key={e.id} className={`grid grid-cols-[72px_minmax(0,1fr)_120px_auto] items-center gap-4 border-b border-[#EFEFEF] py-3 ${e.phase === "over" ? "text-[#6E6E6E]" : ""}`}>
                      <span className="text-[14px] font-semibold">{e.kind_label}</span>
                      <span className="flex min-w-0 flex-col gap-[2px]">
                        <span className="truncate text-[15px] font-semibold">{e.title}</span>
                        <span className="text-[13px] text-[#4A4A4A]">
                          {range(e)}
                          {e.memo ? `, ${e.memo}` : ""}
                        </span>
                      </span>
                      <span className={`text-[15px] ${e.phase === "during" ? "v2-hl font-bold" : "font-semibold"}`}>{left(e)}</span>
                      <span className="flex gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setForm({ id: e.id, student_id: e.student_id, kind: e.kind, title: e.title, date: e.date, end_date: e.end_date ?? "", memo: e.memo ?? "" })
                          }
                          className="h-9 px-2 text-[14px] underline underline-offset-4"
                        >
                          고치기
                        </button>
                        <button type="button" onClick={() => remove(e)} disabled={busy} className="h-9 px-2 text-[14px] text-[#B33F00]">
                          지우기
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>

        {lockedStudent ? null : (
        <aside aria-label="수능 날짜" className="flex w-full min-w-0 md:w-auto md:min-w-[280px] md:max-w-[380px] flex-[1_1_320px] flex-col gap-3 border-t border-[#E8E8E8] px-4 md:border-l md:border-t-0 md:px-[26px] pb-8 pt-[26px]">
          <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">수능 날짜 한 번에</h2>
          <p className="m-0 text-[14px] leading-[1.6] text-[#4A4A4A]">
            수능은 모두 같은 날이라 한 번에 넣을 수 있어요. 이미 같은 날짜가 있는 학생은 건너뛰어요. 날짜는 교육부 발표를 보고 넣어 주세요.
          </p>
          <input className={field} type="date" value={sunDate} onChange={(e) => setSunDate(e.target.value)} aria-label="수능 날짜" />
          <button type="button" onClick={bulk} disabled={busy || !sunDate} className="h-11 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
            모든 학생에게 넣기
          </button>
        </aside>
        )}
      </main>
    </div>
  );
}
