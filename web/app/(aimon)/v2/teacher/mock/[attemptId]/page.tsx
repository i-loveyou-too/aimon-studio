"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { roster, type StudentPick as AdminStudentSummary } from "@/lib/v2/api";
import { mock, type MockAttemptDetail, type MockTrend } from "@/lib/v2/api";
import { addDays, kstIso, shortDateTime, ymd } from "@/lib/v2/format";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { AttemptTag } from "@/components/v2/attempt-tag";
import { PenTextarea } from "@/components/v2/pen-textarea";
import { HandCircle, HandX, PEN_RED } from "@/components/v2/hand";
import { AreaBars, ScoreLine, TrendChart } from "@/components/v2/mock-bits";

const MODE_LABEL: Record<string, string> = { answers: "답안 입력", score: "점수 입력", files: "사진·PDF" };
const NOTE_LABEL: Record<string, string> = { required: "오답노트 꼭 내기", optional: "오답노트 선택", none: "오답노트 없음" };

const numOrNull = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? null : Math.round(Number(v)));

export default function V2TeacherMockAttemptPage() {
  const admin = useAdminSession();
  const params = useParams<{ attemptId: string }>();
  const attemptId = Number(params.attemptId);
  const [d, setD] = useState<MockAttemptDetail | null>(null);
  const [students, setStudents] = useState<AdminStudentSummary[]>([]);
  const [trend, setTrend] = useState<MockTrend | null>(null);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  // editable fields
  const [score, setScore] = useState("");
  const [grade, setGrade] = useState("");
  const [percentile, setPercentile] = useState("");
  const [teacherNote, setTeacherNote] = useState("");
  const [privateMemo, setPrivateMemo] = useState("");
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [resubmitMemo, setResubmitMemo] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [followDue, setFollowDue] = useState(kstIso(addDays(ymd(new Date()), 4), 22));

  const absorb = useCallback((x: MockAttemptDetail) => {
    setD(x);
    setStale(false);
    const s = x.status === "confirmed" ? x.result.score : x.auto_score ?? x.attempt.reported_score;
    setScore(s !== null && s !== undefined ? String(s) : "");
    const g = x.status === "confirmed" ? x.grade : x.computed_grade ?? x.attempt.reported_grade;
    setGrade(g ? String(g) : "");
    setPercentile(x.attempt.percentile !== null ? String(x.attempt.percentile) : "");
    setTeacherNote(x.teacher_note ?? "");
    setPrivateMemo(x.private_memo ?? "");
    setChecks(Object.fromEntries(x.notes.map((n) => [String(n.no), n.teacher_check ?? ""])));
    setRefreshKey((k) => k + 1);
  }, []);

  const load = useCallback(() => {
    mock
      .attempt(attemptId)
      .then(absorb)
      .catch((e) => setError(e instanceof Error ? e.message : "불러오지 못했어요."));
  }, [attemptId, absorb]);

  useEffect(() => {
    if (!admin) return;
    load();
    roster.picks().then(setStudents).catch(() => undefined);
  }, [admin, load]);

  useEffect(() => {
    if (!d) return;
    mock.adminTrend(d.student_id).then(setTrend).catch(() => setTrend(null));
  }, [d?.student_id, d?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<MockAttemptDetail>, done: string) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      absorb(await fn());
      setNotice(done);
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 409 && err.message.includes("새로 불러온")) setStale(true);
      setError(err.message || "처리하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const stats = useMemo(() => Object.fromEntries((d?.stats.questions ?? []).map((q) => [q.no, q])), [d]);
  const noteNos = useMemo(() => {
    if (!d) return [];
    return Array.from(new Set([...d.note_targets, ...d.notes.map((n) => n.no)])).sort((a, b) => a - b);
  }, [d]);

  if (!admin) return null;
  const actor = admin.username || "림쌤";

  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="mock" students={students} studentFilter={d?.student_id ?? null} onStudentFilter={() => undefined} refreshKey={refreshKey} />

      {!d ? (
        <main className="flex-1 px-8 pt-[26px]">
          <BackLink />
          <p className="text-[15px] text-[#4A4A4A]">{error || "불러오는 중이에요…"}</p>
        </main>
      ) : (
        <main className="flex min-w-0 flex-[999_1_560px] flex-wrap">
          <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-9 px-4 pb-12 pt-[26px] md:px-8">
            <div className="flex flex-col gap-3">
              <span className="flex flex-wrap gap-4">
                <BackLink />
                <Link href={`/v2/teacher/students/${d.student_id}?tab=mock`} className="inline-flex h-9 items-center text-[15px] text-[#333] underline underline-offset-4">
                  {d.student_name} 학생 화면
                </Link>
              </span>
              <span className="text-[14px] text-[#4A4A4A]">
                {d.student_name}, {d.exam.kind_label}
              </span>
              <h1 className="m-0 text-[26px] font-bold leading-[1.35] tracking-[-0.035em]">{d.exam_title}</h1>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <AttemptTag r={d} />
                {d.task ? (
                  <span className="text-[14px] text-[#4A4A4A]">
                    {d.task.result_modes.map((m) => MODE_LABEL[m]).join(", ")}, {NOTE_LABEL[d.task.note_mode]}
                  </span>
                ) : null}
                {d.exam.paper_file_id ? (
                  <a href={mock.adminFileUrl(d.exam.paper_file_id)} target="_blank" rel="noreferrer" className="text-[14px] font-semibold underline underline-offset-4">
                    시험지
                  </a>
                ) : null}
                {d.exam.solution_file_id ? (
                  <a href={mock.adminFileUrl(d.exam.solution_file_id)} target="_blank" rel="noreferrer" className="text-[14px] font-semibold underline underline-offset-4">
                    해설지
                  </a>
                ) : null}
              </div>
              {d.key_changed ? (
                <p className="m-0 rounded-xl bg-[#FFF2E8] px-4 py-3 text-[15px] leading-[1.55]">
                  확정 점수({d.result.score}점)와 지금 정답으로 다시 채점한 점수({d.auto_score}점)가 달라요. 정답을 고쳤거나 점수를 직접 바꿨다면 오른쪽에서 확인해 주세요.
                </p>
              ) : null}
            </div>

            <section className="flex flex-col gap-5">
              <ScoreLine
                score={d.result.score}
                total={d.result.total}
                grade={d.result.grade}
                percentile={d.result.percentile}
                prevScore={d.result.prev_score}
                prevTitle={d.result.prev_title}
                average={d.result.average}
                takers={d.result.takers}
                correctCount={d.result.correct_count}
                gradedCount={d.result.graded_count}
              />
              <p className="m-0 text-[14px] text-[#4A4A4A]">
                {[
                  d.auto_score !== null ? `자동 채점 ${d.auto_score}점` : "답안 없이 점수만 냈어요",
                  d.attempt.reported_score !== null ? `학생이 적은 점수 ${d.attempt.reported_score}점` : null,
                  d.attempt.minutes ? `풀이 ${d.attempt.minutes}분` : null,
                  d.taken_at ? `${shortDateTime(d.taken_at)}에 냄` : "아직 안 냄",
                ]
                  .filter(Boolean)
                  .join(", ")}
              </p>
              {d.result.areas.length ? <AreaBars areas={d.result.areas} /> : null}
            </section>

            {d.detailed ? (
              <section className="flex flex-col gap-3">
                <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">문항별 채점</h2>
                <p className="m-0 text-[14px] text-[#5C5C5C]">
                  정답률은 우리 학생이 3명 이상 풀었으면 우리 기록으로, 그보다 적으면 공식 정답률로 보여요.
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-[14px]">
                    <thead>
                      <tr className="text-left text-[13px] text-[#5C5C5C]">
                        <th className="py-2 pl-2 font-semibold">번호</th>
                        <th className="py-2 font-semibold">채점</th>
                        <th className="py-2 font-semibold">낸 답</th>
                        <th className="py-2 font-semibold">정답</th>
                        <th className="py-2 font-semibold">배점</th>
                        <th className="py-2 font-semibold">단원</th>
                        <th className="py-2 pr-2 font-semibold">정답률</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.marks.map((m) => {
                        const st = stats[m.no];
                        const costly = m.correct === false && st?.rate !== null && st?.rate !== undefined && st.rate >= 70;
                        return (
                          <tr key={m.no} className={`border-t border-[#EFEFEF] ${m.correct === false ? "bg-[#FFF8F5]" : ""}`}>
                            <td className="py-2 pl-2 font-bold">{m.no}</td>
                            <td className="py-1">{m.correct ? <HandCircle size={22} /> : <HandX size={22} />}</td>
                            <td className={`py-2 ${m.correct === false ? "font-semibold" : ""}`} style={m.correct === false ? { color: PEN_RED } : undefined}>
                              {m.mine ?? "빈칸"}
                            </td>
                            <td className="py-2">{answerOf(d, m.no)}</td>
                            <td className="py-2">{m.points}</td>
                            <td className="py-2">{m.unit ?? m.area ?? ""}</td>
                            <td className="py-2 pr-2">
                              {st?.rate !== null && st?.rate !== undefined ? (
                                <span className="flex flex-col">
                                  <span>
                                    {st.rate}% {st.difficulty}
                                    {costly ? <b style={{ color: PEN_RED }}> 아까운 문항</b> : null}
                                  </span>
                                  <span className="text-[12px] text-[#6E6E6E]">{st.basis}</span>
                                </span>
                              ) : (
                                <span className="text-[#6E6E6E]">{st && st.own_n ? `응시 ${st.own_n}명, 아직 적음` : "기록 없음"}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : (
              <p className="m-0 text-[15px] text-[#4A4A4A]">문항별 답안이 없어서 빠른 입력 점수로만 기록해요. 빈 문항을 0점으로 치지 않아요.</p>
            )}

            {d.files.length ? (
              <section className="flex flex-col gap-3">
                <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">올린 파일</h2>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
                  {d.files.map((f) => (
                    <a
                      key={f.id}
                      href={mock.adminFileUrl(f.id)}
                      target="_blank"
                      rel="noreferrer"
                      className="relative flex aspect-[3/4] flex-col justify-end overflow-hidden rounded border border-[#DDD8CA] bg-[#FBFAF6]"
                    >
                      {f.content_type.startsWith("image/") ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={mock.adminFileUrl(f.id)} alt={f.file_name} className="absolute inset-0 h-full w-full object-cover" />
                      ) : null}
                      <span className="relative bg-white/90 px-2 py-1 text-[12px] leading-[1.3]">
                        <b className="text-[#8F3200]">{f.purpose === "note" ? "오답노트" : f.purpose === "assignment" ? "과제 첨부" : "시험지"}</b> {f.file_name}
                      </span>
                    </a>
                  ))}
                </div>
              </section>
            ) : null}

            {noteNos.length || d.files.some((f) => f.purpose === "note") ? (
              <section className="flex flex-col gap-4">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">오답노트</h2>
                  <span className="text-[14px] text-[#4A4A4A]">{d.attempt.note_submitted_at ? `${shortDateTime(d.attempt.note_submitted_at)}에 냄` : "아직 안 냄"}</span>
                </div>
                <ol className="m-0 flex list-none flex-col p-0">
                  {noteNos.map((no) => {
                    const n = d.notes.find((x) => x.no === no);
                    const written = n && (n.cause || n.first_try || n.error_point || n.right_way);
                    return (
                      <li key={no} className="flex flex-col gap-2 border-t border-[#E6E6E6] py-4">
                        <div className="flex flex-wrap items-baseline gap-x-3">
                          <b className="text-[16px]">{no}번</b>
                          {n?.cause_label ? <span className="text-[14px]">틀린 이유: {n.cause_label}</span> : null}
                          {n?.retry ? <span className="text-[14px] text-[#4A4A4A]">{n.retry === "ok" ? "다시 풀어서 맞힘" : "설명이 더 필요하다고 함"}</span> : null}
                        </div>
                        {written ? (
                          <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[14px] leading-[1.55]">
                            {n?.first_try ? (
                              <>
                                <dt className="text-[#5C5C5C]">처음 풀이</dt>
                                <dd className="m-0 whitespace-pre-line">{n.first_try}</dd>
                              </>
                            ) : null}
                            {n?.error_point ? (
                              <>
                                <dt className="text-[#5C5C5C]">놓친 곳</dt>
                                <dd className="m-0 whitespace-pre-line">{n.error_point}</dd>
                              </>
                            ) : null}
                            {n?.right_way ? (
                              <>
                                <dt className="text-[#5C5C5C]">올바른 접근</dt>
                                <dd className="m-0 whitespace-pre-line">{n.right_way}</dd>
                              </>
                            ) : null}
                          </dl>
                        ) : (
                          <p className="m-0 text-[14px] text-[#5C5C5C]">웹으로는 안 썼어요. 손글씨 사진을 확인해 주세요.</p>
                        )}
                        <label className="flex items-center gap-2">
                          <span className="flex-none text-[14px] font-semibold" style={{ color: PEN_RED }}>
                            첨삭
                          </span>
                          <input
                            value={checks[String(no)] ?? ""}
                            onChange={(e) => setChecks((c) => ({ ...c, [String(no)]: e.target.value }))}
                            placeholder="한 줄로 남기면 학생 오답노트에 빨간 펜으로 보여요"
                            className="h-10 flex-1 rounded-[10px] border border-[#DADADA] px-3 text-[14px] outline-none focus:border-black"
                          />
                        </label>
                      </li>
                    );
                  })}
                </ol>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(() => mock.updateAttempt(d.id, { version: d.attempt.version, actor, note_checks: checks }), "첨삭을 저장했어요.")}
                  className="h-11 self-start rounded-xl border border-[#CFCFCF] bg-white px-5 text-[15px] font-semibold disabled:opacity-50"
                >
                  첨삭 저장
                </button>
              </section>
            ) : null}

            {Object.keys(d.similar).length ? (
              <section className="flex flex-col gap-3">
                <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">같은 단원 다른 시험 문항</h2>
                <p className="m-0 text-[14px] text-[#5C5C5C]">
                  등록한 시험지에서 단원이 같은 문항이에요. 이 학생이 이미 맞힌 문항은 뺐어요. 고르면 다음 번호의 FIX로 나가고, 출처가 함께 적혀요.
                </p>
                <ul className="m-0 flex list-none flex-col p-0">
                  {Object.entries(d.similar).map(([no, list]) => (
                    <li key={no} className="flex flex-col gap-2 border-t border-[#E6E6E6] py-3">
                      <span className="text-[14px] font-semibold">
                        {no}번에서 틀린 단원: {list[0]?.unit}
                      </span>
                      {list.map((s) => (
                        <label key={s.question_id} className="flex min-h-[40px] cursor-pointer items-center gap-3 text-[14px]">
                          <input
                            type="checkbox"
                            checked={picked.has(s.question_id)}
                            onChange={() =>
                              setPicked((cur) => {
                                const next = new Set(cur);
                                if (next.has(s.question_id)) next.delete(s.question_id);
                                else next.add(s.question_id);
                                return next;
                              })
                            }
                            className="h-5 w-5 accent-black"
                          />
                          <span className="font-medium">
                            {s.exam_title} {s.no}번
                          </span>
                          <span className="text-[#5C5C5C]">
                            {s.points}점{s.rate !== null ? `, 정답률 ${s.rate}% ${s.difficulty ?? ""}` : ""}
                          </span>
                          {s.paper_file_id ? (
                            <a href={mock.adminFileUrl(s.paper_file_id)} target="_blank" rel="noreferrer" className="ml-auto underline underline-offset-4">
                              시험지
                            </a>
                          ) : null}
                        </label>
                      ))}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-1 text-[14px]">
                    <span className="font-semibold">마감</span>
                    <input
                      type="datetime-local"
                      value={followDue.slice(0, 16)}
                      onChange={(e) => setFollowDue(`${e.target.value}:00+09:00`)}
                      className="h-11 rounded-[10px] border border-[#DADADA] px-3 text-[15px]"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy || picked.size === 0}
                    onClick={async () => {
                      setError("");
                      setBusy(true);
                      try {
                        const a = await mock.followup(d.id, { question_ids: Array.from(picked), due_at: followDue });
                        setPicked(new Set());
                        setNotice(`${a.title}을 냈어요. 출처: ${a.source_label ?? d.exam_title}`);
                      } catch (e) {
                        setError(e instanceof Error ? e.message : "과제를 내지 못했어요.");
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="h-11 rounded-xl bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-50"
                  >
                    {picked.size ? `${picked.size}문항 FIX로 내기` : "문항을 골라 주세요"}
                  </button>
                </div>
              </section>
            ) : null}
          </div>

          <aside aria-label="성적 확정" className="flex min-w-[300px] max-w-[420px] flex-[1_1_360px] flex-col gap-6 border-l border-[#E8E8E8] px-[26px] pb-8 pt-[26px]">
            {stale ? (
              <div className="flex flex-col gap-2 rounded-xl bg-[#FFF2E8] p-4">
                <p className="m-0 text-[15px] leading-[1.55]">그 사이에 학생이 답안이나 오답노트를 고쳤어요.</p>
                <button type="button" onClick={load} className="h-10 self-start rounded-[10px] bg-black px-4 text-[14px] font-semibold text-white">
                  새로 불러오기
                </button>
              </div>
            ) : null}

            <div className="flex flex-col gap-3">
              <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">{d.status === "confirmed" ? "확정한 성적" : "성적 확정"}</h2>
              <div className="grid grid-cols-3 gap-2">
                <Num label="점수" value={score} onChange={setScore} />
                <Num label="등급" value={grade} onChange={setGrade} />
                <Num label="백분위" value={percentile} onChange={setPercentile} />
              </div>
              <p className="m-0 text-[13px] text-[#5C5C5C]">
                {d.computed_grade ? `등급컷으로 보면 ${d.computed_grade}등급이에요. ` : ""}
                {d.status === "confirmed" && d.confirmed_at ? `${d.confirmed_by ?? "림쌤"}이 ${shortDateTime(d.confirmed_at)}에 확정했어요.` : "비워 두면 자동 채점 점수로 확정해요."}
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <label htmlFor="teacher-note" className="text-[15px] font-semibold">
                학생과 학부모에게 보일 한마디
              </label>
              <PenTextarea id="teacher-note" value={teacherNote} onChange={setTeacherNote} rows={4} placeholder="14번 계산 실수, 21번 발상. 시간 배분은 지난번보다 좋아졌어." />
            </div>

            {d.status !== "confirmed" ? (
              <button
                type="button"
                disabled={busy || stale}
                onClick={() =>
                  run(
                    () =>
                      mock.confirm(d.id, {
                        version: d.attempt.version,
                        actor,
                        final_score: numOrNull(score),
                        final_grade: numOrNull(grade),
                        teacher_note: teacherNote,
                      }),
                    "성적을 확정했어요. 공개는 아래에서 따로 해요.",
                  )
                }
                className="h-12 rounded-xl bg-black text-[15px] font-semibold text-white disabled:opacity-50"
              >
                성적 확정
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || stale}
                onClick={() =>
                  run(
                    () =>
                      mock.updateAttempt(d.id, {
                        version: d.attempt.version,
                        actor,
                        final_score: numOrNull(score),
                        final_grade: numOrNull(grade),
                        percentile: numOrNull(percentile),
                        teacher_note: teacherNote,
                      }),
                    "저장했어요. 바뀐 점수는 기록에 남아요.",
                  )
                }
                className="h-12 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
              >
                고친 내용 저장
              </button>
            )}

            {d.status === "confirmed" ? (
              <div className="flex flex-col gap-2 rounded-xl border border-[#E3E3E3] p-4">
                <span className="text-[15px] font-semibold">{d.is_shared ? "학생과 학부모에게 공개했어요" : "아직 학생과 학부모에게 안 보여요"}</span>
                <span className="text-[13px] leading-[1.5] text-[#5C5C5C]">
                  {d.is_shared
                    ? `${d.shared_at ? `${shortDateTime(d.shared_at)}부터 ` : ""}학생 화면과, 이 기간 리포트의 모의고사 블록에 보여요.`
                    : "공개하면 학생 화면에 분석이 열리고, 기간이 맞는 리포트에 모의고사 블록으로 들어가요."}
                </span>
                <button
                  type="button"
                  disabled={busy || stale}
                  onClick={() =>
                    run(() => mock.share(d.id, { version: d.attempt.version, shared: !d.is_shared }), d.is_shared ? "공개를 거뒀어요." : "공개했어요.")
                  }
                  className={`mt-1 h-11 rounded-xl text-[15px] font-semibold disabled:opacity-50 ${d.is_shared ? "border border-[#CFCFCF] bg-white" : "bg-black text-white"}`}
                >
                  {d.is_shared ? "공개 거두기" : "학생과 학부모에게 공개"}
                </button>
              </div>
            ) : null}

            <div className="flex flex-col gap-2">
              <label htmlFor="resubmit" className="text-[15px] font-semibold">
                다시 내 달라고 하기
              </label>
              <textarea
                id="resubmit"
                rows={2}
                value={resubmitMemo}
                onChange={(e) => setResubmitMemo(e.target.value)}
                placeholder="21번 오답노트를 풀이 과정까지 다시 써 줘"
                className="resize-none rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.5] outline-none focus:border-black"
              />
              <button
                type="button"
                disabled={busy || stale || !resubmitMemo.trim()}
                onClick={() =>
                  run(async () => {
                    const r = await mock.resubmit(d.id, { version: d.attempt.version, actor, memo: resubmitMemo });
                    setResubmitMemo("");
                    return r;
                  }, d.status === "confirmed" ? "확정을 풀고 다시 내 달라고 했어요." : "다시 내 달라고 했어요.")
                }
                className="h-11 rounded-xl border border-[#CFCFCF] bg-white text-[15px] font-semibold disabled:opacity-50"
              >
                {d.status === "confirmed" ? "확정 풀고 다시 내 달라고 하기" : "다시 내 달라고 하기"}
              </button>
              {d.assignment_memo && d.status === "resubmit" ? <p className="m-0 text-[13px] text-[#5C5C5C]">지난 요청: {d.assignment_memo}</p> : null}
            </div>

            <div className="flex flex-col gap-2">
              <label htmlFor="private" className="text-[15px] font-semibold">
                나만 보는 메모
              </label>
              <textarea
                id="private"
                rows={2}
                value={privateMemo}
                onChange={(e) => setPrivateMemo(e.target.value)}
                className="resize-none rounded-[10px] border border-[#DADADA] p-3 text-[15px] leading-[1.5] outline-none focus:border-black"
              />
              <button
                type="button"
                disabled={busy || stale}
                onClick={() => run(() => mock.updateAttempt(d.id, { version: d.attempt.version, actor, private_memo: privateMemo }), "메모를 저장했어요.")}
                className="h-10 self-start rounded-[10px] border border-[#CFCFCF] bg-white px-4 text-[14px] font-semibold disabled:opacity-50"
              >
                메모 저장
              </button>
            </div>

            <div aria-live="polite" className="min-h-[22px] text-[15px]">
              {error ? <p className="m-0 text-[#B33F00]">{error}</p> : notice ? <p className="m-0 text-[#1E8E4E]">{notice}</p> : null}
            </div>

            {trend && trend.points.length >= 2 ? (
              <div className="flex flex-col gap-3 border-t border-[#EDEDED] pt-5">
                <h2 className="m-0 text-[16px] font-semibold">{d.student_name} 점수 흐름</h2>
                <TrendChart points={trend.points} height={150} />
              </div>
            ) : null}

            {d.history.length ? (
              <div className="flex flex-col gap-2 border-t border-[#EDEDED] pt-5">
                <h2 className="m-0 text-[16px] font-semibold">기록</h2>
                <ol className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-[#4A4A4A]">
                  {d.history.map((h, i) => (
                    <li key={i}>
                      {shortDateTime(h.created_at)} {h.actor}: {h.what}
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </aside>
        </main>
      )}
    </div>
  );
}

function answerOf(d: MockAttemptDetail, no: number): string {
  return d.answer_key[String(no)] ?? "";
}

function BackLink() {
  return (
    <Link href="/v2/teacher/mock" className="inline-flex h-9 items-center gap-1 self-start text-[15px] text-[#333]">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#333" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <path d="M15 6l-6 6 6 6" />
      </svg>
      모의고사
    </Link>
  );
}

function Num({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1 text-[13px] text-[#4A4A4A]">
      {label}
      <input
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ""))}
        className="h-12 rounded-[10px] border border-[#DADADA] px-3 text-[18px] font-semibold text-black outline-none focus:border-black"
      />
    </label>
  );
}
