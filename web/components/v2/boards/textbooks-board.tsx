"use client";

import { FormEvent, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { textbooks, type StudentTextbook, type Textbook, type TextbookUnit } from "@/lib/v2/api";
import { shortDateTime } from "@/lib/v2/format";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { pagesText } from "@/components/v2/textbook-picker";

const KINDS = ["개념서", "유형서", "기출", "EBS", "학교", "기타"];

type Form = {
  id: number | null;
  title: string;
  short_title: string;
  publisher: string;
  subject: string;
  kind: string;
  unitsText: string;
  memo: string;
};

function unitsToText(units: TextbookUnit[]): string {
  return units.map((u) => (u.page_from ? `${u.name} ${u.page_from}-${u.page_to ?? u.page_from}` : u.name)).join("\n");
}

/** "지수와 로그 8-40" -> {name, 8, 40}; a line without pages is just a name. */
function textToUnits(text: string): TextbookUnit[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^(.*?)[\s:]+(\d+)\s*[-~–]\s*(\d+)\s*(?:쪽|p)?$/);
      return m ? { name: m[1].replace(/[\s.:]+$/, ""), page_from: Number(m[2]), page_to: Number(m[3]) } : { name: line, page_from: null, page_to: null };
    });
}

/** Also embedded in the 학생 화면 with lockedStudent: no sidebar, only that student. */
export function TextbooksBoard({ lockedStudent = null }: { lockedStudent?: number | null }) {
  const admin = useAdminSession();
  const search = useSearchParams();
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [studentFilter, setStudentFilter] = useState<number | null>(lockedStudent ?? (Number(search.get("student")) || null));
  const [list, setList] = useState<Textbook[] | null>(null);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [mine, setMine] = useState<StudentTextbook[] | null>(null);
  const [addId, setAddId] = useState<number | "">("");
  const [addRole, setAddRole] = useState<"main" | "sub">("main");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadList = useCallback(() => {
    textbooks
      .list(query.trim() || undefined)
      .then(setList)
      .catch((e) => setError(e instanceof Error ? e.message : "교재를 불러오지 못했어요."));
  }, [query]);

  useEffect(() => {
    if (!admin) return;
    (lockedStudent ? roster.picks(["active", "paused", "left"]).then((r) => r.filter((x) => x.id === lockedStudent)) : roster.picks()).then(setStudents).catch(() => undefined);
  }, [admin]);
  useEffect(() => {
    if (!admin) return;
    const t = setTimeout(loadList, 200);
    return () => clearTimeout(t);
  }, [admin, loadList]);
  useEffect(() => {
    setMine(null);
    if (studentFilter === null) return;
    textbooks.ofStudent(studentFilter).then(setMine).catch(() => setMine([]));
  }, [studentFilter]);

  const name = students.find((s) => s.id === studentFilter)?.name;
  const linkedIds = useMemo(() => new Set((mine ?? []).map((m) => m.textbook.id)), [mine]);

  const run = async <T,>(fn: () => Promise<T>, done: string, after?: (r: T) => void) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await fn();
      after?.(r);
      setNotice(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const body = {
      title: form.title.trim(),
      short_title: form.short_title.trim() || null,
      publisher: form.publisher.trim() || null,
      subject: form.subject.trim() || null,
      kind: form.kind || null,
      units: textToUnits(form.unitsText),
      memo: form.memo.trim() || null,
    };
    run(() => (form.id ? textbooks.update(form.id, body) : textbooks.create(body)), form.id ? "교재를 고쳤어요." : "교재를 넣었어요.", (t) => {
      setForm(null);
      loadList();
      if (!form.id && studentFilter !== null) setAddId(t.id);
    });
  };

  if (!admin) return null;
  const field = "h-11 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const seg = (on: boolean) => `h-9 rounded-[10px] px-3 text-[14px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`;

  return (
    <div className={lockedStudent ? "flex min-w-0 flex-wrap" : "flex min-h-screen flex-wrap content-start md:content-stretch"}>
      {lockedStudent ? null : (
        <TeacherSidebar active="textbooks" students={students} studentFilter={studentFilter} onStudentFilter={setStudentFilter} />
      )}
      <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
        <div className="min-w-0 flex-[999_1_480px] px-4 pb-10 pt-[26px] md:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-[6px]">
              <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">교재</h1>
              <p className="m-0 text-[15px] text-[#4A4A4A]">교재는 한 번 넣어 두고, 오른쪽에서 학생마다 주교재로 정해요.</p>
            </div>
            <div className="flex items-center gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="교재 이름"
                aria-label="교재 검색"
                className="h-10 w-[150px] rounded-[10px] border border-[#DADADA] px-3 text-[15px] outline-none focus:border-black"
              />
              <button
                type="button"
                onClick={() => setForm({ id: null, title: "", short_title: "", publisher: "", subject: "", kind: "", unitsText: "", memo: "" })}
                className="h-10 rounded-[10px] bg-black px-4 text-[15px] font-semibold text-white"
              >
                새 교재
              </button>
            </div>
          </div>
          <p className="m-0 mt-3 min-h-[22px] text-[15px]" aria-live="polite">
            {error ? <span className="text-[#B33F00]">{error}</span> : notice ? <span className="text-[#1E8E4E]">{notice}</span> : null}
          </p>

          {form ? (
            <form onSubmit={save} aria-label="교재" className="mt-2 flex max-w-[640px] flex-col gap-4 rounded-2xl border border-[#E0E0E0] p-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr]">
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">교재 이름</span>
                  <input className={field} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="수능특강 수학Ⅰ" required />
                </label>
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">줄인 이름</span>
                  <input className={field} value={form.short_title} onChange={(e) => setForm({ ...form, short_title: e.target.value })} placeholder="수특 수1" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">출판사</span>
                  <input className={field} value={form.publisher} onChange={(e) => setForm({ ...form, publisher: e.target.value })} placeholder="EBS" />
                </label>
                <label className="flex flex-col gap-2">
                  <span className="text-[14px] font-semibold">과목</span>
                  <input className={field} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="수학Ⅰ" />
                </label>
              </div>
              <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
                <legend className="mb-2 p-0 text-[14px] font-semibold">종류</legend>
                <div className="flex flex-wrap gap-[6px]">
                  {KINDS.map((k) => (
                    <button key={k} type="button" aria-pressed={form.kind === k} onClick={() => setForm({ ...form, kind: form.kind === k ? "" : k })} className={seg(form.kind === k)}>
                      {k}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="flex flex-col gap-2">
                <span className="text-[14px] font-semibold">단원 (한 줄에 하나, 쪽은 뒤에)</span>
                <textarea
                  rows={6}
                  value={form.unitsText}
                  onChange={(e) => setForm({ ...form, unitsText: e.target.value })}
                  placeholder={"지수와 로그 8-40\n지수함수와 로그함수 41-78\n삼각함수 79-120"}
                  className="resize-y rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.6] outline-none focus:border-black"
                />
                <span className="text-[13px] text-[#5C5C5C]">과제 낼 때 단원을 고르면 쪽이 자동으로 채워져요. 비워 둬도 돼요.</span>
              </label>
              <label className="flex flex-col gap-2">
                <span className="text-[14px] font-semibold">메모</span>
                <input className={field} value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} />
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={busy || !form.title.trim()} className="h-11 rounded-xl bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-50">
                  {form.id ? "고친 내용 저장" : "교재 넣기"}
                </button>
                <button type="button" onClick={() => setForm(null)} className="h-11 rounded-xl bg-[#F0F0F0] px-5 text-[15px] font-semibold">
                  닫기
                </button>
                {form.id ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm("이 교재를 지울까요?")) return;
                      run(() => textbooks.remove(form.id!), "교재를 지웠어요.", () => {
                        setForm(null);
                        loadList();
                      });
                    }}
                    className="ml-auto h-11 px-3 text-[15px] font-semibold text-[#B33F00]"
                  >
                    지우기
                  </button>
                ) : null}
              </div>
            </form>
          ) : null}

          <ul className="m-0 mt-4 list-none border-t border-[#E6E6E6] p-0">
            {list && !list.length ? <li className="py-6 text-[15px] text-[#4A4A4A]">{query ? "이 이름의 교재가 없어요." : "아직 넣은 교재가 없어요. 새 교재로 시작해 보세요."}</li> : null}
            {(list ?? []).map((t) => (
              <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-[#EFEFEF] py-3">
                <span className="flex min-w-0 flex-col gap-[2px]">
                  <span className="truncate text-[15px] font-semibold">
                    {t.title}
                    {t.short_title ? <span className="ml-2 text-[13px] font-normal text-[#5C5C5C]">{t.short_title}</span> : null}
                  </span>
                  <span className="text-[13px] text-[#5C5C5C]">
                    {[t.publisher, t.subject, t.kind, t.units.length ? `단원 ${t.units.length}개` : null, t.students ? `${t.students}명이 쓰는 중` : null]
                      .filter((v, i, all) => v && all.indexOf(v) === i)
                      .join(", ")}
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  {studentFilter !== null && !linkedIds.has(t.id) ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => textbooks.link(studentFilter, t.id, "main"), `${name}의 주교재로 넣었어요.`, setMine)}
                      className="h-9 rounded-lg border border-[#CFCFCF] px-3 text-[13px] font-semibold"
                    >
                      {name} 주교재로
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() =>
                      setForm({
                        id: t.id,
                        title: t.title,
                        short_title: t.short_title ?? "",
                        publisher: t.publisher ?? "",
                        subject: t.subject ?? "",
                        kind: t.kind ?? "",
                        unitsText: unitsToText(t.units),
                        memo: t.memo ?? "",
                      })
                    }
                    className="h-9 px-2 text-[14px] underline underline-offset-4"
                  >
                    고치기
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <aside aria-label="학생 교재" className="flex w-full min-w-0 md:w-auto md:min-w-[300px] md:max-w-[440px] flex-[1_1_380px] flex-col gap-4 border-t border-[#E8E8E8] px-4 md:border-l md:border-t-0 md:px-[26px] pb-8 pt-[26px]">
          {studentFilter === null ? (
            <p className="m-0 text-[15px] leading-[1.6] text-[#4A4A4A]">왼쪽 메뉴에서 학생을 고르면 그 학생의 주교재를 정할 수 있어요. 주교재는 여러 권이어도 돼요.</p>
          ) : (
            <>
              <h2 className="m-0 text-[21px] font-bold tracking-[-0.025em]">{name} 교재</h2>
              {mine && !mine.length ? <p className="m-0 text-[15px] text-[#4A4A4A]">아직 정한 교재가 없어요.</p> : null}
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {(mine ?? []).map((m) => (
                  <li key={m.link_id} className={`flex flex-col gap-2 rounded-xl border border-[#E3E3E3] p-3 ${m.is_active ? "" : "opacity-60"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex min-w-0 flex-col gap-[2px]">
                        <span className="text-[15px] font-semibold">{m.textbook.title}</span>
                        <span className="text-[13px] text-[#5C5C5C]">
                          {m.last
                            ? `과제 ${m.homework_count}번, 마지막 ${[pagesText(m.last.page_from, m.last.page_to), m.last.problems].filter(Boolean).join(" ") || m.last.title} (${shortDateTime(m.last.due_at)})`
                            : "아직 이 교재로 낸 과제가 없어요"}
                          {m.is_active ? "" : ", 다 끝냄"}
                        </span>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-[6px]">
                      {(["main", "sub"] as const).map((r) => (
                        <button
                          key={r}
                          type="button"
                          aria-pressed={m.role === r}
                          disabled={busy}
                          onClick={() => run(() => textbooks.updateLink(m.link_id, { role: r }), "바꿨어요.", setMine)}
                          className={seg(m.role === r)}
                        >
                          {r === "main" ? "주교재" : "부교재"}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => textbooks.updateLink(m.link_id, { is_active: !m.is_active }), m.is_active ? "다 끝낸 교재로 옮겼어요." : "다시 쓰는 교재로 옮겼어요.", setMine)}
                        className="h-9 px-2 text-[13px] underline underline-offset-4"
                      >
                        {m.is_active ? "다 끝냄" : "다시 쓰기"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => textbooks.unlink(m.link_id), "목록에서 뺐어요. 이미 낸 과제는 그대로예요.", setMine)}
                        className="ml-auto h-9 px-2 text-[13px] text-[#B33F00]"
                      >
                        빼기
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex flex-col gap-2 border-t border-[#EDEDED] pt-4">
                <span className="text-[15px] font-semibold">교재 더하기</span>
                <select className={field} value={addId} onChange={(e) => setAddId(e.target.value ? Number(e.target.value) : "")}>
                  <option value="">교재 고르기</option>
                  {(list ?? [])
                    .filter((t) => !linkedIds.has(t.id))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                </select>
                <div className="flex gap-2">
                  {(["main", "sub"] as const).map((r) => (
                    <button key={r} type="button" aria-pressed={addRole === r} onClick={() => setAddRole(r)} className={seg(addRole === r)}>
                      {r === "main" ? "주교재" : "부교재"}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={busy || addId === ""}
                    onClick={() =>
                      run(() => textbooks.link(studentFilter, addId as number, addRole), "넣었어요. 과제 낼 때 바로 떠요.", (r) => {
                        setMine(r);
                        setAddId("");
                      })
                    }
                    className="ml-auto h-9 rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white disabled:opacity-50"
                  >
                    넣기
                  </button>
                </div>
              </div>
            </>
          )}
        </aside>
      </main>
    </div>
  );
}
