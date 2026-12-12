import type { Report } from "@/lib/v2/api";
import { longDateTime, periodText, shortDateTime } from "@/lib/v2/format";
import { PenText } from "@/components/v2/feedback-note";
import { HandBox, HandCircle, HandStar, HandX, StarRating } from "@/components/v2/hand";
import { StatusTag } from "@/components/v2/status-icon";
import { AreaBars, ScoreLine, TrendChart, TrendFacts, WrongList, dayText, isCostly } from "@/components/v2/mock-bits";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] items-start gap-3 border-b border-[#EFEFEF] py-[14px] last:border-b-0">
      <dt className="text-[15px] text-[#5C5C5C]">{label}</dt>
      <dd className="m-0 text-[16px] leading-[1.55]">{children}</dd>
    </div>
  );
}

/**
 * One learning report, exactly as students and parents see it.
 * `audience` only changes how the reader is addressed.
 */
export function ReportView({ report, audience }: { report: Report; audience: "student" | "parent" | "teacher" }) {
  const s = report.summary;
  const name = audience === "student" ? "" : `${report.student_name} 학생은 `;
  return (
    <article className="flex flex-col gap-9">
      <header className="flex flex-col gap-2">
        <p className="m-0 text-[15px] text-[#4A4A4A]">{periodText(report.period_start, report.period_end)}</p>
        <h1 className="m-0 text-[26px] font-bold leading-[1.4] tracking-[-0.035em]">{report.title}</h1>
      </header>

      {report.teacher_comment ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 flex items-center gap-2 text-[19px] font-bold tracking-[-0.02em]">
            <HandStar size={24} rotate={-8} />
            림쌤 한마디
          </h2>
          <div className="v2-graph rounded-md border border-[#E3DED0] px-[18px] py-5">
            <p className="m-0 whitespace-pre-wrap break-words text-[16px] leading-[1.75]">
              <PenText text={report.teacher_comment} />
            </p>
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-1">
        <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">이 기간에는</h2>
        <dl className="m-0">
          <Row label="수업">{s.lessons ? `${name}수업을 ${s.lessons}번 들었어요.` : "이 기간에는 수업이 없었어요."}</Row>
          <Row label="과제">
            {s.assignments ? (
              <span className="flex flex-col gap-1">
                <span>
                  {s.assignments}개 중 {s.on_time}개를 제때 냈어요.
                </span>
                {s.late ? <span className="text-[15px] text-[#4A4A4A]">{s.late}개는 마감 뒤에 냈어요.</span> : null}
                {s.missing ? <span className="text-[15px] font-semibold text-[#B33F00]">{s.missing}개는 아직 안 냈어요.</span> : null}
                {s.waiting ? <span className="text-[15px] text-[#4A4A4A]">{s.waiting}개는 아직 마감 전이에요.</span> : null}
              </span>
            ) : (
              "이 기간에 마감인 과제가 없었어요."
            )}
          </Row>
          {s.avg_understanding ? (
            <Row label="이해도">
              <span className="flex flex-wrap items-center gap-2">
                <StarRating value={Math.round(s.avg_understanding)} />
                <span className="text-[15px] text-[#4A4A4A]">수업 평균 {s.avg_understanding.toFixed(1)}</span>
              </span>
            </Row>
          ) : null}
          {s.wrong_items ? <Row label="틀린 문항">{`${s.wrong_items}문항은 오답 자료로 다시 풀어요.`}</Row> : null}
          {s.mocks ? (
            <Row label="모의고사">
              {report.mocks
                .map((m) => `${m.exam_title} ${m.score ?? "–"}점${m.grade ? ` ${m.grade}등급` : ""}`)
                .join(", ")}
            </Row>
          ) : null}
        </dl>
      </section>

      {report.mocks.length ? <MockBlock report={report} /> : null}

      {report.lessons.length ? (
        <section className="flex flex-col gap-4">
          <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">수업별 기록</h2>
          <ol className="m-0 flex list-none flex-col p-0">
            {report.lessons.map((l) => {
              return (
                <li key={l.id} className="flex flex-col gap-3 border-t border-[#E6E6E6] py-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-col gap-1">
                      <span className="text-[14px] text-[#5C5C5C]">{longDateTime(l.starts_at)}</span>
                      <h3 className="m-0 text-[17px] font-semibold leading-[1.4]">{l.title}</h3>
                      <div className="flex flex-col gap-1 text-[14px] text-[#4A4A4A]">
                        <span>{[l.subject, l.session_no ? `${l.session_no}회차` : null].filter(Boolean).join(", ")}</span>
                        {l.topics ? <span className="whitespace-pre-wrap break-words">{l.topics}</span> : null}
                      </div>
                    </div>
                    {l.understanding ? (
                      <span className="flex-none pt-5" aria-label={`이해도 5점 중 ${l.understanding}점`}>
                        <span className="flex">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <HandStar key={n} size={18} filled={n <= l.understanding!} />
                          ))}
                        </span>
                      </span>
                    ) : null}
                  </div>
                  {l.good ? (
                    <p className="m-0 flex gap-2 text-[15px] leading-[1.65]">
                      <HandCircle size={20} className="mt-[2px] flex-none" />
                      <span className="whitespace-pre-wrap break-words">
                        <PenText text={l.good} />
                      </span>
                    </p>
                  ) : null}
                  {l.fix ? (
                    <p className="m-0 flex gap-2 text-[15px] leading-[1.65]">
                      <HandX size={20} className="mt-[2px] flex-none" />
                      <span className="whitespace-pre-wrap break-words">
                        <PenText text={l.fix} />
                      </span>
                    </p>
                  ) : null}
                  {l.mocks?.length ? <p className="m-0 text-[14px] text-[#4A4A4A]">다룬 모의고사: {l.mocks.join(", ")}</p> : null}
                  {!l.good && !l.fix ? <p className="m-0 text-[14px] text-[#5C5C5C]">이 수업 피드백은 아직 없어요.</p> : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {report.assignments.length ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">과제 기록</h2>
          <ul className="m-0 list-none p-0">
            {report.assignments.map((a) => (
              <li key={a.id} className="flex items-start gap-3 border-t border-[#E6E6E6] py-4">
                <HandBox
                  state={a.status === "late" || a.status === "resubmit" ? "attention" : a.submitted_at ? "checked" : "empty"}
                  size={26}
                  className="mt-[2px] flex-none"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-[16px] font-medium leading-[1.4]">{a.title}</span>
                  <span className="text-[14px] text-[#4A4A4A]">
                    {shortDateTime(a.due_at)} 마감
                    {a.submitted_at ? `, ${shortDateTime(a.submitted_at)}에 냄${a.submitted_late ? " (늦게 냄)" : ""}` : ""}
                  </span>
                </span>
                <span className="flex-none pt-[2px]">
                  <StatusTag status={a.status} lateDays={a.late_days} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

/** 모의고사 block. Only results the teacher confirmed and chose to share ever reach a report. */
function MockBlock({ report }: { report: Report }) {
  const trend = report.mock_trend;
  return (
    <section className="flex flex-col gap-5">
      <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">모의고사</h2>
      <ol className="m-0 flex list-none flex-col p-0">
        {report.mocks.map((m) => {
          const costly = m.wrong.filter(isCostly);
          return (
            <li key={m.attempt_id} className="flex flex-col gap-4 border-t border-[#E6E6E6] py-5">
              <div className="flex flex-col gap-1">
                {m.taken_on ? <span className="text-[14px] text-[#5C5C5C]">{dayText(m.taken_on)}에 응시</span> : null}
                <h3 className="m-0 text-[17px] font-semibold leading-[1.4]">{m.exam_title}</h3>
              </div>
              <ScoreLine
                score={m.score}
                total={m.total}
                grade={m.grade}
                percentile={m.percentile}
                prevScore={m.prev_score}
                prevTitle={m.prev_title}
                average={m.average}
                takers={m.takers}
                correctCount={m.correct_count}
                gradedCount={m.graded_count}
              />
              {m.teacher_note ? (
                <div className="v2-graph rounded-md border border-[#E3DED0] px-4 py-4">
                  <p className="m-0 whitespace-pre-wrap break-words text-[15px] leading-[1.7]">
                    <PenText text={m.teacher_note} />
                  </p>
                </div>
              ) : null}
              {m.areas.length ? <AreaBars areas={m.areas} /> : null}
              {m.wrong.length ? (
                <div className="flex flex-col gap-1">
                  <p className="m-0 text-[15px]">
                    틀린 문항 {m.wrong.length}개
                    {costly.length ? (
                      <span className="text-[#4A4A4A]">
                        , 그중 {costly.map((w) => `${w.no}번`).join(", ")}은 정답률이 높아 놓치면 아까운 문항이에요.
                      </span>
                    ) : null}
                  </p>
                  <WrongList wrong={m.wrong} compact />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {trend && trend.points.length >= 2 ? (
        <div className="flex flex-col gap-4 border-t border-[#E6E6E6] pt-5">
          <h3 className="m-0 text-[17px] font-semibold">지금까지 점수 흐름</h3>
          <TrendChart points={trend.points} />
          <TrendFacts trend={trend} />
        </div>
      ) : null}
    </section>
  );
}
