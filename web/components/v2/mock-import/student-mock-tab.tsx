"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { mock, mockImport, type ImportDraftRow, type MockAttemptRow, type MockExamRow, type MockTemplate, type MockTrend, type StudentPick } from "@/lib/v2/api";
import { ymd } from "@/lib/v2/format";
import { CreateAssignmentDialog } from "@/components/v2/create-assignment-dialog";
import { AttemptTag } from "@/components/v2/attempt-tag";
import { TrendChart } from "@/components/v2/mock-bits";
import { MockExamEditor } from "@/components/v2/mock-import/import-editor";
import { toast } from "@/components/v2/toast";

type Mode = null | "common" | "custom" | "record";

/**
 * 학생 화면의 모의고사 탭. 세 가지 등록 방식:
 * 공통 모의고사 (공용 시험지 배정), 개인 맞춤 (이 학생 전용 시험지 등록 + 배정을 한 흐름으로),
 * 성적만 기록 (시험지 없이 점수·등급·오답 번호).
 */
export function StudentMockTab({ studentId, students, initialImport = null }: { studentId: number; students: StudentPick[]; initialImport?: number | null }) {
  const [mode, setMode] = useState<Mode>(null);
  const [editing, setEditing] = useState<number | null>(initialImport);
  const [rows, setRows] = useState<MockAttemptRow[] | null>(null);
  const [own, setOwn] = useState<MockExamRow[]>([]);
  const [drafts, setDrafts] = useState<ImportDraftRow[]>([]);
  const [trend, setTrend] = useState<MockTrend | null>(null);
  const [assignExam, setAssignExam] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    mock.attempts({ student_id: studentId }).then(setRows).catch((e) => setError(e instanceof Error ? e.message : "불러오지 못했어요."));
    mock.exams(undefined, "student", studentId).then(setOwn).catch(() => setOwn([]));
    mockImport.list(studentId).then(setDrafts).catch(() => setDrafts([]));
    mock.adminTrend(studentId).then(setTrend).catch(() => setTrend(null));
  }, [studentId]);

  useEffect(() => {
    load();
  }, [load]);

  const openEditor = (id: number) => {
    setEditing(id);
    const u = new URL(window.location.href);
    u.searchParams.set("import", String(id));
    window.history.replaceState(null, "", u.toString());
  };
  const closeEditor = () => {
    setEditing(null);
    const u = new URL(window.location.href);
    u.searchParams.delete("import");
    window.history.replaceState(null, "", u.toString());
    load();
  };

  if (editing)
    return (
      <MockExamEditor
        importId={editing}
        students={students}
        onBack={closeEditor}
        onFinished={(r) => {
          setNotice(r.assignment ? `"${r.exam.title}"을 등록하고 과제로 냈어요.` : `"${r.exam.title}"을 등록했어요.`);
          closeEditor();
        }}
      />
    );

  const card = (on: boolean) => `flex min-h-[76px] flex-col items-start justify-center gap-1 rounded-2xl px-4 text-left ${on ? "border-2 border-black" : "border border-[#DADADA] bg-white"}`;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="group" aria-label="모의고사 등록">
        <button type="button" aria-pressed={mode === "common"} onClick={() => setMode("common")} className={card(mode === "common")}>
          <span className="text-[16px] font-bold">공통 모의고사</span>
          <span className="text-[13px] text-[#5C5C5C]">공용 시험지를 골라 과제로 내요</span>
        </button>
        <button type="button" aria-pressed={mode === "custom"} onClick={() => setMode(mode === "custom" ? null : "custom")} className={card(mode === "custom")}>
          <span className="text-[16px] font-bold">개인 맞춤 시험지</span>
          <span className="text-[13px] text-[#5C5C5C]">PDF·텍스트로 이 학생 전용 시험지를 만들고 바로 내요</span>
        </button>
        <button type="button" aria-pressed={mode === "record"} onClick={() => setMode(mode === "record" ? null : "record")} className={card(mode === "record")}>
          <span className="text-[16px] font-bold">성적만 기록</span>
          <span className="text-[13px] text-[#5C5C5C]">시험지 없이 점수·등급·틀린 번호만</span>
        </button>
      </div>

      {notice ? <p className="m-0 text-[15px] text-[#1E8E4E]" aria-live="polite">{notice}</p> : null}
      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}

      {mode === "custom" ? <CustomStart studentId={studentId} onStarted={openEditor} /> : null}
      {mode === "record" ? (
        <RecordForm
          studentId={studentId}
          onDone={(title) => {
            setMode(null);
            setNotice(`"${title}" 성적을 기록했어요. 확정된 성적이고, 학생·학부모 공개는 따로 해요.`);
            load();
          }}
        />
      ) : null}

      {drafts.length ? (
        <section className="flex flex-col gap-2" aria-label="검토 중인 시험지">
          <h3 className="m-0 text-[16px] font-bold">검토 중인 시험지</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {drafts.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6E6E6] px-4 py-3 text-[15px]">
                <span>
                  {d.title || "제목 없음"} <span className="text-[13px] text-[#5C5C5C]">{d.question_count}문항, {d.status === "analyzing" ? "분석 중" : d.status === "failed" ? "분석 실패 (직접 입력 가능)" : "검토 대기"}</span>
                </span>
                <span className="flex gap-2">
                  <button type="button" onClick={() => openEditor(d.id)} className="h-10 rounded-[10px] bg-black px-3 text-[14px] font-semibold text-white">
                    이어서 검토
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm("이 가져오기를 버릴까요? 등록한 시험지는 영향 없어요.")) return;
                      await mockImport.remove(d.id).catch(() => undefined);
                      load();
                    }}
                    className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]"
                  >
                    버리기
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {trend && trend.points.length >= 2 ? (
        <section className="flex flex-col gap-2 rounded-2xl border border-[#E0E0E0] p-4" aria-label="성적 추이">
          <h3 className="m-0 text-[16px] font-bold">성적 추이</h3>
          <TrendChart points={trend.points} />
        </section>
      ) : null}

      <section className="flex flex-col gap-2" aria-label="응시 기록">
        <h3 className="m-0 text-[16px] font-bold">응시 기록</h3>
        {rows === null ? (
          <p className="m-0 text-[15px] text-[#4A4A4A]">불러오는 중…</p>
        ) : rows.length ? (
          <ul className="m-0 flex list-none flex-col divide-y divide-[#EFEFEF] rounded-2xl border border-[#E0E0E0] p-0">
            {rows.map((r) => (
              <li key={r.id}>
                <Link href={`/v2/teacher/mock/${r.id}?from=student`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-[#FAFAFA]">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[15px] font-semibold">
                      {r.record_only ? <span className="mr-2 rounded bg-[#F2F2F2] px-[6px] text-[12px]">성적만</span> : null}
                      {r.private_exam && !r.record_only ? <span className="mr-2 rounded bg-[#EEF4FF] px-[6px] text-[12px]">개인</span> : null}
                      {r.exam_title}
                    </span>
                    <span className="text-[13px] text-[#5C5C5C]">
                      {r.taken_at ? ymd(r.taken_at) : "아직 안 봄"}
                      {r.score !== null ? `, ${r.score}점` : r.graded_count ? `, 정답 ${r.correct_count}/${r.graded_count} (${Math.round(((r.correct_count ?? 0) / r.graded_count) * 100)}%)` : ""}
                      {r.grade ? `, ${r.grade}등급` : ""}
                      {r.wrong_count !== null ? `, 오답 ${r.wrong_count}` : ""}
                    </span>
                  </span>
                  <AttemptTag r={r} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-[15px] text-[#4A4A4A]">아직 모의고사 기록이 없어요. 위에서 등록해 보세요.</p>
        )}
      </section>

      {own.filter((x) => !x.record_only).length ? (
        <section className="flex flex-col gap-2" aria-label="이 학생 전용 시험지">
          <h3 className="m-0 text-[16px] font-bold">이 학생 전용 시험지</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {own
              .filter((x) => !x.record_only)
              .map((x) => (
                <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6E6E6] px-4 py-3 text-[15px]">
                  <span>
                    {x.title}{" "}
                    <span className="text-[13px] text-[#5C5C5C]">
                      {x.question_count}문항{x.scored ? `, ${x.total_points}점` : ", 배점 없음"}
                      {x.unverified_count ? `, 정답 확인 필요 ${x.unverified_count}` : ""}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setAssignExam(x.id)} className="h-10 rounded-[10px] bg-black px-3 text-[14px] font-semibold text-white">
                      과제로 내기
                    </button>
                    <Link href={`/v2/teacher/mock/exams/${x.id}`} className="flex h-10 items-center rounded-[10px] border border-[#DADADA] px-3 text-[14px]">
                      정답·배점 고치기
                    </Link>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const d = await mockImport.copyExam(x.id, "student", studentId);
                          openEditor(d.id);
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "복제하지 못했어요.");
                        }
                      }}
                      className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]"
                    >
                      복제해서 새로
                    </button>
                  </span>
                </li>
              ))}
          </ul>
        </section>
      ) : null}

      {mode === "common" || assignExam ? (
        <CreateAssignmentDialog
          students={students}
          defaultStudent={studentId}
          initialKind="mock"
          lockStudent
          defaultExam={assignExam}
          onClose={() => {
            setMode(null);
            setAssignExam(null);
          }}
          onCreated={() => {
            setMode(null);
            setAssignExam(null);
            setNotice("모의고사를 과제로 냈어요.");
            load();
          }}
        />
      ) : null}
    </div>
  );
}

/** 시험지 가져오기 시작 (studentId가 있으면 그 학생 전용, 없으면 공용). PDF와 텍스트를 같이 줄 수 있어요. */
export function CustomStart({ studentId, onStarted }: { studentId: number | null; onStarted: (id: number) => void }) {
  const scope = studentId ? "student" : "common";
  const [title, setTitle] = useState("");
  const [count, setCount] = useState("");
  const [text, setText] = useState("");
  const [paper, setPaper] = useState<File | null>(null);
  const [answer, setAnswer] = useState<File | null>(null);
  const [useAi, setUseAi] = useState(true);
  const [commons, setCommons] = useState<MockExamRow[]>([]);
  const [copyFrom, setCopyFrom] = useState<number | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tpl, setTpl] = useState<MockTemplate | null>(null);
  const [showTpl, setShowTpl] = useState(false);

  useEffect(() => {
    mock.exams().then(setCommons).catch(() => setCommons([]));
    mockImport.template().then(setTpl).catch(() => setTpl(null));
  }, []);

  const isTemplate = !!tpl && text.includes(tpl.version);
  const copy = async (value: string, what: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast(`${what}을 복사했어요.`);
    } catch {
      setShowTpl(true);
      toast("복사하지 못했어요. 아래 양식을 직접 선택해서 복사해 주세요.", { tone: "error" });
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (copyFrom !== "") {
        const d = await mockImport.copyExam(copyFrom, scope, studentId);
        onStarted(d.id);
        return;
      }
      if (!paper && !answer && !text.trim() && !count) throw new Error("PDF를 올리거나, 텍스트를 붙여 넣거나, 문항 수를 적어 주세요.");
      if (!paper && !answer && !text.trim()) {
        // 빈 표에서 직접 입력: 문항 수만큼 빈 줄을 만든다.
        const d = await mockImport.create({ scope, student_id: studentId, title: title.trim(), text: "", question_count: Number(count) || null, use_ai: false }, null, null).catch(async () => {
          throw new Error("빈 표를 만들지 못했어요.");
        });
        onStarted(d.id);
        return;
      }
      const d = await mockImport.create({ scope, student_id: studentId, title: title.trim(), text: text.trim(), question_count: Number(count) || null, use_ai: useAi }, paper, answer);
      onStarted(d.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "시작하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const field = "h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const file = "text-[14px] file:mr-3 file:h-10 file:rounded-[10px] file:border file:border-[#DADADA] file:bg-white file:px-3 file:text-[14px]";

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl border border-[#E0E0E0] p-5" aria-label="시험지 가져오기">
      <h3 className="m-0 text-[17px] font-bold">{studentId ? "개인 맞춤 시험지 만들기" : "공용 시험지 가져오기"}</h3>
      <p className="m-0 text-[14px] leading-[1.6] text-[#4A4A4A]">
        정답표·CSV·엑셀 복사·JSON은 AI 없이 바로 읽어요. PDF나 자유 글만 AI가 문항 구조를 뽑고, 문제 풀이는 하지 않아요. AI가 읽은 정답은 확인 전까지 자동 채점에 쓰지 않아요. 학생 이름·연락처는 AI에 보내지 않아요.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">시험 이름</span>
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="비우면 PDF에서 읽어요" />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">문항 수 (선택)</span>
          <input className={field} inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ""))} placeholder="자유" />
        </label>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">시험지 PDF</span>
          <input type="file" accept="application/pdf,image/*" className={file} onChange={(e) => setPaper(e.target.files?.[0] ?? null)} />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">정답지·해설지 PDF</span>
          <input type="file" accept="application/pdf,image/*" className={file} onChange={(e) => setAnswer(e.target.files?.[0] ?? null)} />
        </label>
      </div>
      {tpl ? (
        <div className="flex flex-col gap-3 rounded-xl border border-[#D9E4D2] bg-[#F5F9F2] p-4">
          <div className="flex flex-col gap-1">
            <span className="text-[15px] font-semibold">정해진 양식으로 붙여 넣기 (AI 비용 없음)</span>
            <ol className="m-0 flex flex-col gap-[2px] pl-5 text-[14px] leading-[1.6] text-[#3E4A38]">
              <li>요청문을 복사해서 ChatGPT 같은 곳에 시험지·정답표 사진과 함께 보내요.</li>
              <li>받은 답을 아래 칸에 그대로 붙여 넣어요. 앞뒤 말이나 코드블록이 있어도 괜찮아요.</li>
              <li>여기서는 파서가 바로 읽어서 검토 화면으로 넘어가요. 정답은 대조한 뒤 확인해 주세요.</li>
            </ol>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => copy(tpl.prompt, "요청문")} className="h-10 rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white">
              요청문 복사
            </button>
            <button type="button" onClick={() => copy(tpl.template, "빈 양식")} className="h-10 rounded-[10px] border border-[#B9C9AE] bg-white px-3 text-[14px]">
              빈 양식만 복사
            </button>
            <button type="button" aria-expanded={showTpl} onClick={() => setShowTpl((v) => !v)} className="h-10 rounded-[10px] px-3 text-[14px] underline underline-offset-4">
              {showTpl ? "양식 접기" : "양식 보기"}
            </button>
          </div>
          {showTpl ? <pre className="m-0 max-h-[240px] overflow-auto whitespace-pre rounded-lg border border-[#D9E4D2] bg-white p-3 text-[12px] leading-[1.55]">{tpl.template}</pre> : null}
        </div>
      ) : null}
      <label className="flex flex-col gap-2">
        <span className="text-[14px] font-semibold">텍스트 붙여 넣기 (선택)</span>
        <textarea
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"채운 양식, 또는 1.③ 2.⑤ 3.① …\n엑셀에서 복사한 번호·정답·배점·단원 표, JSON, CSV, 마크다운 표"}
          className="rounded-[10px] border border-[#DADADA] p-3 text-[14px] leading-[1.6] outline-none focus:border-black"
        />
        {isTemplate ? <span className="text-[13px] font-semibold text-[#2F6B1F]">AIMON 양식이에요. AI 없이 바로 읽고, 올린 PDF는 보기용으로만 둬요.</span> : null}
      </label>
      <label className="flex items-center gap-2 text-[15px]">
        <input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} className="h-5 w-5 accent-black" />
        PDF·자유 글은 AI로 분석 (끄면 표에서 직접 입력)
      </label>
      {commons.length ? (
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">또는 기존 시험지 복제해서 시작</span>
          <select className={field} value={copyFrom} onChange={(e) => setCopyFrom(e.target.value ? Number(e.target.value) : "")}>
            <option value="">복제하지 않음</option>
            {commons.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title} ({x.question_count}문항)
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}
      <button type="submit" disabled={busy} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
        {busy ? "올리는 중" : copyFrom !== "" ? "복제해서 검토하기" : isTemplate ? "양식 읽고 검토하기" : paper || answer || text.trim() ? "분석하고 검토하기" : "빈 표로 직접 입력"}
      </button>
    </form>
  );
}

export function RecordForm({ studentId, onDone }: { studentId: number; onDone: (title: string) => void }) {
  const [title, setTitle] = useState("");
  const [heldOn, setHeldOn] = useState(ymd(new Date()));
  const [count, setCount] = useState("");
  const [score, setScore] = useState("");
  const [grade, setGrade] = useState("");
  const [pct, setPct] = useState("");
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const nums = (v: string) => (v.match(/\d+/g) ?? []).map(Number);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await mockImport.record(studentId, {
        title: title.trim(),
        held_on: heldOn || null,
        question_count: count ? Number(count) : null,
        score: score ? Number(score) : null,
        grade: grade ? Number(grade) : null,
        percentile: pct ? Number(pct) : null,
        wrong_nos: nums(wrong),
      });
      onDone(title.trim() || "모의고사 기록");
    } catch (err) {
      setError(err instanceof Error ? err.message : "기록하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };
  const field = "h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const n = Number(count) || 0;
  const w = nums(wrong).length;

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl border border-[#E0E0E0] p-5" aria-label="성적만 기록">
      <h3 className="m-0 text-[17px] font-bold">성적만 기록</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_170px]">
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">시험 이름</span>
          <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="비우면 '모의고사 기록'" />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[14px] font-semibold">응시일</span>
          <input type="date" className={field} value={heldOn} onChange={(e) => setHeldOn(e.target.value)} />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            ["원점수", score, setScore],
            ["등급", grade, setGrade],
            ["백분위", pct, setPct],
            ["문항 수", count, setCount],
          ] as const
        ).map(([label, v, set]) => (
          <label key={label} className="flex flex-col gap-2">
            <span className="text-[14px] font-semibold">{label}</span>
            <input className={field} inputMode="numeric" value={v} onChange={(e) => set(e.target.value.replace(/\D/g, ""))} />
          </label>
        ))}
      </div>
      <label className="flex flex-col gap-2">
        <span className="text-[14px] font-semibold">틀린 번호 (선택, 문항 수를 같이 적어 주세요)</span>
        <input className={field} value={wrong} onChange={(e) => setWrong(e.target.value)} placeholder="14, 21, 29, 30" />
      </label>
      {n && w ? <p className="m-0 text-[14px] text-[#4A4A4A]">정답 {n - w}/{n}문항 ({Math.round(((n - w) / n) * 100)}%)</p> : null}
      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}
      <button type="submit" disabled={busy} className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50">
        {busy ? "기록하는 중" : "성적 기록"}
      </button>
    </form>
  );
}
