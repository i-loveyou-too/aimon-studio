// 모의고사 pieces shared by the student screen, the teacher screen and the report.
// Same pen-on-paper language as the rest of 2.0: black ink, yellow marker, red pen for mistakes.

import type { AreaRow, MockTrend, PointsRow, TrendPoint, WrongRow } from "@/lib/v2/api";
import { HandX, PEN_RED } from "@/components/v2/hand";
import { dayOfDate } from "@/lib/v2/format";

/** "11월 10일" */
export function dayText(dateStr: string | null): string {
  if (!dateStr) return "";
  const d = dayOfDate(dateStr);
  return `${d.m}월 ${d.d}일`;
}

/** Big score with the details people ask about first. */
export function ScoreLine({
  score,
  total,
  grade,
  percentile,
  prevScore,
  prevTitle,
  average,
  takers,
  correctCount,
  gradedCount,
}: {
  score: number | null;
  total: number;
  grade: number | null;
  percentile?: number | null;
  prevScore?: number | null;
  prevTitle?: string | null;
  average?: number | null;
  takers?: number;
  /** 배점 없는 시험지: 점수 대신 정답 개수·정답률 */
  correctCount?: number | null;
  gradedCount?: number | null;
}) {
  if (score === null && gradedCount) {
    const rate = Math.round(((correctCount ?? 0) / gradedCount) * 100);
    return (
      <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[40px] font-bold leading-none tracking-[-0.04em]">
          {correctCount ?? 0}
          <span className="ml-1 text-[18px] font-semibold tracking-normal text-[#4A4A4A]">/ {gradedCount}문항 정답</span>
        </span>
        <span className="v2-hl text-[19px] font-bold">정답률 {rate}%</span>
        {grade ? <span className="text-[16px]">{grade}등급</span> : null}
      </p>
    );
  }
  const diff = score !== null && prevScore !== null && prevScore !== undefined ? score - prevScore : null;
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[40px] font-bold leading-none tracking-[-0.04em]">
          {score ?? "–"}
          <span className="ml-1 text-[18px] font-semibold tracking-normal text-[#4A4A4A]">/ {total}점</span>
        </span>
        {grade ? <span className="v2-hl text-[19px] font-bold">{grade}등급</span> : null}
        {percentile !== null && percentile !== undefined ? <span className="text-[16px] text-[#333]">백분위 {percentile}</span> : null}
      </p>
      {diff !== null ? (
        <p className="m-0 text-[15px] text-[#333]">
          {diff === 0 ? (
            "지난 시험과 점수가 같아요."
          ) : (
            <>
              {prevTitle ? `지난 시험(${prevTitle})보다 ` : "지난 시험보다 "}
              {diff > 0 ? <b>{diff}점 올랐어요.</b> : <b className="text-[#B33F00]">{-diff}점 내려갔어요.</b>}
            </>
          )}
        </p>
      ) : null}
      {average !== null && average !== undefined && takers ? (
        <p className="m-0 text-[14px] text-[#5C5C5C]">같은 시험을 본 림쌤 학생 {takers}명 평균은 {average}점이에요.</p>
      ) : null}
    </div>
  );
}

/** 영역별 득점. Track is the area's full points, ink is what was earned. */
export function AreaBars({ areas }: { areas: AreaRow[] }) {
  if (!areas.length) return null;
  return (
    <dl className="m-0 flex flex-col gap-3">
      {areas.map((a) => {
        // Without 배점 the bar counts questions instead of points.
        const byCount = !a.total && !!a.count;
        const got = byCount ? a.correct ?? 0 : a.got;
        const all = byCount ? a.count ?? 0 : a.total;
        const pct = all ? Math.round((got / all) * 100) : 0;
        return (
          <div key={a.area} className="grid grid-cols-[92px_1fr_76px] items-center gap-3">
            <dt className="text-[15px]">{a.area}</dt>
            <dd className="m-0 h-[10px] overflow-hidden rounded-[3px] bg-[#EEEBE2]" aria-hidden="true">
              <span className="block h-full bg-black" style={{ width: `${pct}%` }} />
            </dd>
            <dd className="m-0 text-right text-[15px]">
              <b>{got}</b>
              <span className="text-[#5C5C5C]">
                {" "}
                / {all}
                {byCount ? "개" : ""}
              </span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function PointsTable({ rows }: { rows: PointsRow[] }) {
  if (!rows.length) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-2 p-0 text-[15px]">
      {rows.map((r) => (
        <li key={r.points}>
          {r.points}점 문항 <b>{r.correct}</b>
          <span className="text-[#5C5C5C]"> / {r.count}개</span>
        </li>
      ))}
    </ul>
  );
}

/** A wrong question the class mostly gets right is worth calling out: 놓치면 아까운 문항. */
export function isCostly(w: WrongRow): boolean {
  return w.rate !== null && w.rate >= 70;
}

export function WrongList({ wrong, compact = false }: { wrong: WrongRow[]; compact?: boolean }) {
  if (!wrong.length) return <p className="m-0 text-[15px] text-[#333]">틀린 문항이 없어요.</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {wrong.map((w) => (
        <li key={w.no} className={`flex items-start gap-3 border-t border-[#EFEFEF] ${compact ? "py-3" : "py-[14px]"}`}>
          <span className="relative flex h-8 w-10 flex-none items-center justify-center text-[17px] font-bold">
            {w.no}
            <HandX size={30} className="absolute -right-1 -top-[2px] opacity-80" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
            <span className="text-[15px] font-semibold leading-[1.4]">
              {w.unit || w.area || `${w.no}번`}
              <span className="ml-2 text-[14px] font-normal text-[#5C5C5C]">{w.points}점</span>
            </span>
            <span className="text-[14px] leading-[1.5] text-[#4A4A4A]">
              {[
                w.rate !== null ? `정답률 ${w.rate}%${w.difficulty ? `, ${w.difficulty}` : ""}` : null,
                w.cause_label ? `틀린 이유: ${w.cause_label}` : null,
                w.mine ? `낸 답 ${w.mine}` : w.mine === null ? "빈칸" : null,
              ]
                .filter(Boolean)
                .join(". ")}
            </span>
          </span>
          {isCostly(w) ? (
            <span className="flex-none pt-[2px] text-[13px] font-semibold" style={{ color: PEN_RED }}>
              아까운 문항
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Score trend, drawn like a line on graph paper. Points are scaled to each exam's total,
 * so a 100-point and a 50-point paper sit on the same 0–100 scale.
 */
export function TrendChart({ points, height = 168 }: { points: TrendPoint[]; height?: number }) {
  const usable = points.filter((p) => p.score !== null && p.total > 0);
  if (usable.length < 2) return null;
  const W = 420;
  const H = height;
  const padX = 28;
  const padTop = 22;
  const padBottom = 34;
  const vals = usable.map((p) => Math.round(((p.score as number) / p.total) * 100));
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 10) / 10) * 10);
  const hi = Math.min(100, Math.ceil((Math.max(...vals) + 5) / 10) * 10);
  const x = (i: number) => padX + (i * (W - padX * 2)) / (usable.length - 1);
  const y = (v: number) => padTop + ((hi - v) * (H - padTop - padBottom)) / Math.max(1, hi - lo);
  // A slight wobble so the line reads as drawn, not plotted.
  const path = vals
    .map((v, i) => {
      if (i === 0) return `M${x(0)},${y(v)}`;
      const px = x(i - 1);
      const py = y(vals[i - 1]);
      const cx = (px + x(i)) / 2;
      return `Q${cx},${(py + y(v)) / 2 + (i % 2 ? -3 : 3)} ${x(i)},${y(v)}`;
    })
    .join(" ");
  const label = usable.map((p) => `${p.exam_title} ${p.score}점`).join(", ");
  const grid = [];
  for (let g = lo; g <= hi; g += 10) grid.push(g);
  return (
    <figure className="m-0 flex flex-col gap-2">
      <div className="v2-graph overflow-hidden rounded-md border border-[#E3DED0]">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`점수 흐름: ${label}`} className="block">
          {grid.map((g) => (
            <g key={g}>
              <line x1={padX - 6} x2={W - padX + 6} y1={y(g)} y2={y(g)} stroke="#D9D3C2" strokeWidth={1} strokeDasharray={g === lo || g === hi ? undefined : "3 4"} />
              <text x={4} y={y(g) + 4} fontSize={12} fill="#7A7466">
                {g}
              </text>
            </g>
          ))}
          <path d={path} fill="none" stroke="#000" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
          {vals.map((v, i) => {
            const last = i === vals.length - 1;
            return (
              <g key={usable[i].attempt_id}>
                {last ? <circle cx={x(i)} cy={y(v)} r={11} fill="#FFD60A" opacity={0.85} /> : null}
                <circle cx={x(i)} cy={y(v)} r={4.2} fill={last ? "#000" : "#fff"} stroke="#000" strokeWidth={2} />
                <text x={x(i)} y={y(v) - 12} textAnchor="middle" fontSize={15} fontWeight={700}>
                  {usable[i].score}
                </text>
                <text x={x(i)} y={H - 12} textAnchor={i === 0 ? "start" : last ? "end" : "middle"} dx={i === 0 ? -padX + 6 : last ? padX - 6 : 0} fontSize={12.5} fill="#4A4A4A">
                  {shortExam(usable[i].exam_title)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <figcaption className="text-[13px] text-[#5C5C5C]">100점 만점으로 맞춰 그렸어요. 노란 점이 가장 최근 시험이에요.</figcaption>
    </figure>
  );
}

/** "2025 6월 평가원" stays, long class titles get trimmed for the axis. */
export function shortExam(title: string): string {
  return title.length > 9 ? `${title.slice(0, 8)}…` : title;
}

/** Everything the trend says, as words for screen readers and for people who skip charts. */
export function TrendFacts({ trend }: { trend: MockTrend }) {
  const four = trend.by_points.find((p) => p.points === 4);
  return (
    <div className="flex flex-col gap-4">
      {trend.weak_units.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-[16px] font-semibold">여러 시험에서 또 틀린 단원</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {trend.weak_units.map((w) => (
              <li key={w.unit} className="flex flex-col gap-[2px]">
                <span className="text-[15px]">
                  <span className="v2-hl font-semibold">{w.unit}</span> 시험 {w.exams}번
                </span>
                <span className="text-[13px] leading-[1.5] text-[#5C5C5C]">{w.items.join(", ")}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {trend.causes.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-[16px] font-semibold">오답노트에 적은 틀린 이유</h3>
          <p className="m-0 text-[15px] leading-[1.6]">
            {trend.causes.map((c, i) => (
              <span key={c.cause}>
                {i ? ", " : ""}
                {c.label} <b>{c.count}</b>번
              </span>
            ))}
          </p>
        </div>
      ) : null}
      {four ? (
        <p className="m-0 text-[15px] text-[#333]">
          4점 문항은 지금까지 {four.count}개 중 <b>{four.correct}개</b>를 맞혔어요.
        </p>
      ) : null}
    </div>
  );
}
