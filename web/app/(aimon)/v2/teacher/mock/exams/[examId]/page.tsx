"use client";

import { ChangeEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { mock, type MockExamDetail, type MockExamInput, type MockExamKind, type MockQuestionInput } from "@/lib/v2/api";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { CustomStart } from "@/components/v2/mock-import/student-mock-tab";
import { MockExamEditor } from "@/components/v2/mock-import/import-editor";

const KINDS: { key: MockExamKind; label: string }[] = [
  { key: "official", label: "평가원·교육청·수능" },
  { key: "private", label: "사설 모의고사" },
  { key: "class", label: "수업용 실전" },
];
const ELECTIVES = ["", "확률과 통계", "미적분", "기하"];

/** 수능 수학 30문항: 1–15, 23–28 객관식, 16–22, 29–30 단답형. 배점 합 100. */
function suneungTemplate(elective: string): MockQuestionInput[] {
  return Array.from({ length: 30 }, (_, i) => {
    const no = i + 1;
    const short = (no >= 16 && no <= 22) || no >= 29;
    const points = [1, 2, 23].includes(no) ? 2 : [9, 10, 11, 12, 13, 14, 15, 20, 21, 22, 28, 29, 30].includes(no) ? 4 : 3;
    return {
      no,
      answer: "",
      form: short ? "short" : "choice",
      points,
      area: no >= 23 ? elective || "선택과목" : null,
      unit: null,
      qtype: null,
      public_rate: null,
    };
  });
}

function blankQuestions(n: number): MockQuestionInput[] {
  return Array.from({ length: n }, (_, i) => ({ no: i + 1, answer: "", form: "choice", points: 3, area: null, unit: null, qtype: null, public_rate: null }));
}

export default function V2TeacherExamEditPage() {
  const admin = useAdminSession();
  const router = useRouter();
  const params = useParams<{ examId: string }>();
  const isNew = params.examId === "new";
  const examId = isNew ? null : Number(params.examId);

  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [detail, setDetail] = useState<MockExamDetail | null>(null);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<MockExamKind>("class");
  const [heldOn, setHeldOn] = useState("");
  const [elective, setElective] = useState("");
  const [memo, setMemo] = useState("");
  const [cuts, setCuts] = useState<string[]>(Array(8).fill(""));
  const [questions, setQuestions] = useState<MockQuestionInput[]>(() => suneungTemplate(""));
  const [paste, setPaste] = useState("");
  const [count, setCount] = useState("20");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [importId, setImportId] = useState<number | null>(null);
  const [resumeImportId, setResumeImportId] = useState<number | null>(null);

  useEffect(() => {
    if (!admin) return;
    roster.picks().then(setStudents).catch(() => undefined);
  }, [admin, examId]);

  function absorb(x: MockExamDetail) {
    setDetail(x);
    setTitle(x.title);
    setKind(x.kind);
    setHeldOn(x.held_on ?? "");
    setElective(x.elective ?? "");
    setMemo(x.memo ?? "");
    setCuts(Array.from({ length: 8 }, (_, i) => (x.grade_cuts[i] == null ? "" : String(x.grade_cuts[i]))));
    setQuestions(x.questions);
  }

  const total = useMemo(() => questions.reduce((s, q) => s + (q.points || 0), 0), [questions]);
  const missing = questions.filter((q) => !q.answer.trim()).map((q) => q.no);
  const statsByNo = useMemo(() => Object.fromEntries((detail?.stats.questions ?? []).map((s) => [s.no, s])), [detail]);

  const setQ = (no: number, patch: Partial<MockQuestionInput>) => setQuestions((qs) => qs.map((q) => (q.no === no ? { ...q, ...patch } : q)));

  const applyPaste = () => {
    const tokens = paste
      .replace(/[①②③④⑤]/g, (c) => String("①②③④⑤".indexOf(c) + 1))
      .split(/[\s,]+/)
      .filter(Boolean);
    if (!tokens.length) return;
    setQuestions((qs) => qs.map((q, i) => (tokens[i] !== undefined ? { ...q, answer: tokens[i] } : q)));
    setNotice(`정답 ${Math.min(tokens.length, questions.length)}개를 앞에서부터 채웠어요.`);
  };

  const save = async () => {
    setError("");
    setNotice("");
    // 아는 등급만 넣어도 돼요: 빈 칸은 null, 끝의 빈 칸은 뺌
    const cutVals: (number | null)[] = cuts.map((c) => (c.trim() ? Number(c) : null));
    while (cutVals.length && cutVals[cutVals.length - 1] === null) cutVals.pop();
    const body: MockExamInput = {
      title: title.trim(),
      held_on: heldOn || null,
      kind,
      subject: "수학",
      elective: elective || null,
      grade_cuts: cutVals,
      memo: memo.trim() || null,
      questions: questions.map((q) => ({
        ...q,
        answer: q.answer.trim(),
        area: q.area?.trim() || null,
        unit: q.unit?.trim() || null,
        qtype: q.qtype?.trim() || null,
        // An empty answer is kept as 확인 필요 and left out of auto grading.
        answer_status: q.answer.trim() ? "verified" : "unverified",
      })),
    };
    setBusy(true);
    try {
      if (examId === null) {
        const created = await mock.createExam(body);
        router.replace(`/v2/teacher/mock/exams/${created.id}`);
      } else {
        absorb(await mock.updateExam(examId, body));
        setNotice(detail && detail.takers ? "저장했어요. 확정 전 성적은 바뀐 정답으로 다시 채점돼요." : "저장했어요.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const upload = async (purpose: "paper" | "solution", e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || examId === null) return;
    setBusy(true);
    setError("");
    try {
      absorb(await mock.examFile(examId, purpose, f));
      setNotice(purpose === "paper" ? "시험지를 올렸어요." : "해설지를 올렸어요. 학생이 응시 결과를 낸 뒤에 열려요.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "올리지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (examId === null) return;
    if (!window.confirm("이 시험지를 지울까요? 되돌릴 수 없어요.")) return;
    setError("");
    setBusy(true);
    try {
      await mock.deleteExam(examId);
      router.replace("/v2/teacher/mock/exams");
    } catch (e) {
      setError(e instanceof Error ? e.message : "지우지 못했어요.");
      setBusy(false);
    }
  };

  if (!admin) return null;
  if (isNew) {
    return (
      <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
        <TeacherSidebar active="mock" students={students} studentFilter={null} onStudentFilter={() => undefined} />
        <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-6 px-5 pb-16 pt-6 md:px-8 md:pt-[26px]">
          {importId === null ? (
            <>
              <Link href="/v2/teacher/mock/exams" className="self-start text-[15px] underline">시험지 목록으로</Link>
              <h1 className="m-0 text-[26px] font-bold">새 시험지</h1>
              <p className="m-0 max-w-[760px] text-[14px] leading-6 text-[#4A4A4A]">직접 입력, PDF·AI 분석, AIMON 양식, 기존 시험지 복제를 같은 검토 화면에서 이어서 진행해요.</p>
              {resumeImportId !== null ? <button type="button" onClick={() => setImportId(resumeImportId)} className="h-11 max-w-[320px] rounded-xl border border-[#DADADA] bg-white text-[14px] font-semibold">저장한 시험지 이어서 작성</button> : null}
              <div className="max-w-[760px]"><CustomStart studentId={null} onStarted={(id) => { setResumeImportId(null); setImportId(id); }} /></div>
            </>
          ) : (
            <div className="mx-auto w-full max-w-[1280px]">
              <MockExamEditor
                importId={importId}
                students={students}
                allowAssign={false}
                onBack={() => { setResumeImportId(importId); setImportId(null); }}
                onFinished={({ exam }) => { setResumeImportId(null); router.replace(`/v2/teacher/mock/exams/${exam.id}`); }}
              />
            </div>
          )}
        </main>
      </div>
    );
  }
  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="mock" students={students} studentFilter={null} onStudentFilter={() => undefined} />
      <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-5 px-5 pb-16 pt-6 md:px-8 md:pt-[26px]">
        <div className="flex items-center justify-between gap-3">
          <Link href="/v2/teacher/mock/exams" className="text-[15px] underline">시험지 목록으로</Link>
          <button type="button" onClick={remove} disabled={busy} className="h-10 rounded-lg border border-[#DADADA] px-3 text-[14px] disabled:opacity-50">
            {busy ? "삭제 중..." : "시험지 지우기"}
          </button>
        </div>
        {error ? <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-[14px] font-semibold text-[#B33F00]">{error}</p> : null}
        <MockExamEditor
          existingExamId={examId!}
          students={students}
          allowAssign={false}
          onBack={() => router.replace("/v2/teacher/mock/exams")}
          onFinished={() => undefined}
        />
      </main>
    </div>
  );
  const field = "v2-field h-11 text-[15px]";
  const cell = "h-9 w-full rounded-md border border-[#DADADA] bg-white px-2 text-[14px] outline-none focus:border-black";
  const seg = (on: boolean) => `h-11 rounded-[10px] px-3 text-[14px] ${on ? "bg-black font-semibold text-white" : "border border-[#DADADA] bg-white"}`;

  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="mock" students={students} studentFilter={null} onStudentFilter={() => undefined} />
      <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-8 px-8 pb-16 pt-[26px]">
        <div className="flex flex-col gap-2">
          <Link href="/v2/teacher/mock/exams" className="inline-flex h-9 items-center gap-1 self-start text-[15px] text-[#333]">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M15 6l-6 6 6 6" />
            </svg>
            시험지
          </Link>
          <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">{isNew ? "새 시험지" : title || "시험지"}</h1>
          {detail ? (
            <p className="m-0 text-[15px] text-[#4A4A4A]">
              {detail?.takers ? `림쌤 학생 ${detail!.takers}명이 응시했어요${detail!.stats.average !== null ? `, 평균 ${detail!.stats.average}점` : ""}.` : "아직 응시한 학생이 없어요."}
            </p>
          ) : null}
        </div>

        <section className="grid max-w-[760px] grid-cols-1 gap-4 md:grid-cols-2">
          <label className="flex flex-col gap-2 md:col-span-2">
            <span className="text-[15px] font-semibold">시험 이름</span>
            <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="2025 6월 평가원, 실전 모의고사 3회" />
          </label>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0 md:col-span-2">
            <legend className="mb-2 p-0 text-[15px] font-semibold">종류</legend>
            <div className="flex flex-wrap gap-2">
              {KINDS.map((k) => (
                <button key={k.key} type="button" aria-pressed={kind === k.key} onClick={() => setKind(k.key)} className={seg(kind === k.key)}>
                  {k.label}
                </button>
              ))}
            </div>
            <span className="text-[13px] text-[#5C5C5C]">수업용 실전은 등급컷 없이 점수, 오답, 풀이 시간 중심으로 봐요.</span>
          </fieldset>
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">시행일</span>
            <input className={field} type="date" value={heldOn} onChange={(e) => setHeldOn(e.target.value)} />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-[15px] font-semibold">선택과목</span>
            <select className={field} value={elective} onChange={(e) => setElective(e.target.value)}>
              {ELECTIVES.map((x) => (
                <option key={x} value={x}>
                  {x || "없음"}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-2 md:col-span-2">
            <span className="text-[15px] font-semibold">메모</span>
            <input className={field} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="나만 보는 메모" />
          </label>
        </section>

        <section className="flex max-w-[980px] flex-col gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">문항</h2>
            <span className={`text-[15px] ${total === 100 ? "" : "font-semibold text-[#B33F00]"}`}>
              {questions.length}문항, 배점 합 {total}점{missing.length ? `, 정답 빈칸 ${missing.length}개 (확인 필요로 저장, 자동 채점 안 함)` : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <button type="button" onClick={() => setQuestions(suneungTemplate(elective))} className="h-10 rounded-[10px] border border-[#CFCFCF] bg-white px-4 text-[14px] font-semibold">
              수능형 30문항 틀
            </button>
            <label className="flex items-center gap-2 text-[14px]">
              <input className="h-10 w-16 rounded-[10px] border border-[#DADADA] px-2 text-right" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, ""))} aria-label="문항 수" />
              문항
            </label>
            <button
              type="button"
              onClick={() => {
                const n = Math.min(60, Math.max(1, Number(count) || 0));
                setQuestions(blankQuestions(n));
              }}
              className="h-10 rounded-[10px] border border-[#CFCFCF] bg-white px-4 text-[14px] font-semibold"
            >
              빈 틀 만들기
            </button>
          </div>
          <div className="flex flex-col gap-2">
            <label htmlFor="paste" className="text-[14px] font-semibold">
              정답 한 번에 넣기
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="paste"
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                placeholder="해설지 정답표를 그대로 붙여넣기: 3 5 1 2 4 ... 또는 ③ ⑤ ①"
                className="h-11 min-w-[280px] flex-1 rounded-[10px] border border-[#DADADA] px-3 text-[15px] outline-none focus:border-black"
              />
              <button type="button" onClick={applyPaste} className="h-11 rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white">
                1번부터 채우기
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-[14px]">
              <thead>
                <tr className="text-left text-[13px] text-[#5C5C5C]">
                  <th className="w-12 py-2 font-semibold">번호</th>
                  <th className="w-[104px] py-2 font-semibold">형식</th>
                  <th className="w-[96px] py-2 font-semibold">정답</th>
                  <th className="w-[76px] py-2 font-semibold">배점</th>
                  <th className="w-[130px] py-2 font-semibold">영역</th>
                  <th className="py-2 font-semibold">단원 (같은 단원끼리 문항 추천)</th>
                  <th className="w-[86px] py-2 font-semibold">공식 정답률</th>
                  {detail?.takers ? <th className="w-[120px] py-2 font-semibold">우리 정답률</th> : null}
                </tr>
              </thead>
              <tbody>
                {questions.map((q) => {
                  const st = statsByNo[q.no];
                  return (
                    <tr key={q.no} className="border-t border-[#EFEFEF]">
                      <td className="py-[6px] font-bold">{q.no}</td>
                      <td className="py-[6px] pr-2">
                        <select className={cell} value={q.form} onChange={(e) => setQ(q.no, { form: e.target.value as "choice" | "short" })} aria-label={`${q.no}번 형식`}>
                          <option value="choice">객관식</option>
                          <option value="short">단답형</option>
                        </select>
                      </td>
                      <td className="py-[6px] pr-2">
                        <input
                          className={`${cell} ${q.answer.trim() && q.answer_status !== "unverified" ? "" : "border-[#E8B4A5] bg-[#FFF6F2]"}`}
                          title={q.answer_status === "unverified" && q.answer ? "확인 필요: 저장하면 확인한 정답으로 채점해요" : undefined}
                          value={q.answer}
                          onChange={(e) => setQ(q.no, { answer: e.target.value })}
                          inputMode="numeric"
                          aria-label={`${q.no}번 정답`}
                        />
                      </td>
                      <td className="py-[6px] pr-2">
                        <select className={cell} value={q.points ?? ""} onChange={(e) => setQ(q.no, { points: e.target.value ? Number(e.target.value) : null })} aria-label={`${q.no}번 배점`}>
                          <option value="">모름</option>
                          {[2, 3, 4, 5, 6].map((p) => (
                            <option key={p} value={p}>
                              {p}점
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-[6px] pr-2">
                        <input className={cell} value={q.area ?? ""} onChange={(e) => setQ(q.no, { area: e.target.value })} placeholder="수학Ⅰ" aria-label={`${q.no}번 영역`} />
                      </td>
                      <td className="py-[6px] pr-2">
                        <input className={cell} value={q.unit ?? ""} onChange={(e) => setQ(q.no, { unit: e.target.value })} placeholder="삼각함수의 그래프" aria-label={`${q.no}번 단원`} />
                      </td>
                      <td className="py-[6px] pr-2">
                        <input
                          className={cell}
                          value={q.public_rate ?? ""}
                          onChange={(e) => {
                            const v = e.target.value.replace(/[^0-9]/g, "");
                            setQ(q.no, { public_rate: v === "" ? null : Math.min(100, Number(v)) });
                          }}
                          inputMode="numeric"
                          placeholder="%"
                          aria-label={`${q.no}번 공식 정답률`}
                        />
                      </td>
                      {detail?.takers ? (
                        <td className="py-[6px] text-[13px]">
                          {st && st.own_rate !== null ? (
                            <span>
                              {st.own_rate}% <span className="text-[#6E6E6E]">({st.own_n}명)</span>
                            </span>
                          ) : (
                            <span className="text-[#6E6E6E]">답안 없음</span>
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="flex max-w-[760px] flex-col gap-3">
          <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">등급컷</h2>
          <p className="m-0 text-[14px] text-[#5C5C5C]">각 등급의 가장 낮은 원점수예요. 아는 등급만 넣어도 되고, 자체 모의고사처럼 없으면 비워 두세요. 등급은 확실할 때만 자동으로 나와요.</p>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
            {cuts.map((c, i) => (
              <label key={i} className="flex flex-col gap-1 text-[13px] text-[#4A4A4A]">
                {i + 1}등급
                <input
                  className="h-11 rounded-[10px] border border-[#DADADA] px-2 text-center text-[15px] font-semibold text-black outline-none focus:border-black"
                  inputMode="numeric"
                  value={c}
                  onChange={(e) => setCuts((cs) => cs.map((x, j) => (j === i ? e.target.value.replace(/[^0-9]/g, "") : x)))}
                />
              </label>
            ))}
          </div>
        </section>

        {!isNew ? (
          <section className="flex max-w-[760px] flex-col gap-3">
            <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">시험지와 해설지</h2>
            <p className="m-0 text-[14px] text-[#5C5C5C]">시험지는 학생이 바로 열 수 있고, 해설지는 응시 결과를 낸 뒤에 열려요.</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(["paper", "solution"] as const).map((p) => {
                const f = detail?.files.find((x) => x.purpose === p);
                return (
                  <div key={p} className="flex items-center justify-between gap-3 rounded-xl border border-[#E3E3E3] px-4 py-3">
                    <span className="flex min-w-0 flex-col">
                      <span className="text-[15px] font-semibold">{p === "paper" ? "시험지" : "해설지"}</span>
                      {f ? (
                        <a href={mock.adminFileUrl(f.id)} target="_blank" rel="noreferrer" className="truncate text-[13px] underline underline-offset-4">
                          {f.file_name}
                        </a>
                      ) : (
                        <span className="text-[13px] text-[#5C5C5C]">아직 없음</span>
                      )}
                    </span>
                    <label className="flex h-10 flex-none cursor-pointer items-center rounded-[10px] border border-[#CFCFCF] px-3 text-[14px] font-semibold">
                      {f ? "바꾸기" : "올리기"}
                      <input type="file" accept="application/pdf,image/*" className="sr-only" onChange={(e) => upload(p, e)} disabled={busy} />
                    </label>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <div className="sticky bottom-0 flex max-w-[980px] flex-wrap items-center gap-3 border-t border-[#E8E8E8] bg-white py-4">
          <button type="button" onClick={save} disabled={busy} className="h-12 rounded-xl bg-black px-6 text-[15px] font-semibold text-white disabled:opacity-50">
            {isNew ? "시험지 등록" : "저장"}
          </button>
          {!isNew ? (
            <button type="button" onClick={remove} disabled={busy} className="h-12 rounded-xl px-4 text-[15px] font-semibold text-[#B33F00] disabled:opacity-50">
              지우기
            </button>
          ) : null}
          <span aria-live="polite" className="text-[15px]">
            {error ? <span className="text-[#B33F00]">{error}</span> : notice ? <span className="text-[#1E8E4E]">{notice}</span> : null}
          </span>
        </div>
      </main>
    </div>
  );
}
