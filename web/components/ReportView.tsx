"use client";
// The period report as a parent reads it: real numbers only, the teacher's comment at the end in pen.
const md = (s: string) => s.slice(5).replace("-", "/");
const kst = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });

export default function ReportView({ r, student, channel }: { r: any; student: string; channel?: string }) {
  const s = r.stats || {};
  const hw = s.homework;
  return (
    <div className="sheet stack report" data-testid="report">
      <div className="spread">
        <div><h1>{student} 학습 리포트</h1><p className="muted">{md(r.start)} ~ {md(r.end)}{channel ? ` · ${channel}` : ""}</p></div>
      </div>
      {s.lessons && (
        <section><h3 className="underline-pen">수업 {s.lessons.length}회</h3>
          <ul className="plain">{s.lessons.map((l: any, i: number) => <li key={i}><span className="check">✓</span> {kst(l.at)} {l.title}{l.note ? <span className="muted"> — {l.note}</span> : null}</li>)}
            {!s.lessons.length && <li className="muted">기간 안에 수업 기록이 없어요.</li>}</ul></section>
      )}
      {hw && (
        <section><h3 className="underline-pen">과제</h3>
          <p>{hw.total ? <><b>{hw.done}</b> / {hw.total} 완료 <span className={hw.done / hw.total < 0.7 ? "pen" : "check"}>({Math.round((100 * hw.done) / hw.total)}%)</span></> : <span className="muted">기간 안 과제가 없어요.</span>}</p></section>
      )}
      {s.study_minutes != null && <section><h3 className="underline-pen">공부 시간</h3><p><b>{Math.floor(s.study_minutes / 60)}시간 {s.study_minutes % 60}분</b></p></section>}
      {s.worksheets && (
        <section><h3 className="underline-pen">학습지 {s.worksheets.length}장</h3>
          <ul className="plain">{s.worksheets.map((w: any, i: number) => <li key={i} className="spread"><span>{w.title}</span>
            <span className="pen">{w.score != null ? `${w.score}/${w.total}점` : ""} {w.correct}/{w.graded} 맞음</span></li>)}
            {!s.worksheets.length && <li className="muted">기간 안 제출한 학습지가 없어요.</li>}</ul></section>
      )}
      {s.units?.length > 0 && (
        <section><h3 className="underline-pen">단원별 정답률</h3>
          {s.units.map((u: any) => (
            <div key={u.unit} style={{ margin: "6px 0" }}>
              <div className="spread small"><span>{u.unit}</span><span className={u.rate < 60 ? "pen" : ""}>{u.correct}/{u.total} · {u.rate}%</span></div>
              <div className={`bar${u.rate < 60 ? " low" : ""}`}><i style={{ width: `${u.rate}%` }} /></div>
            </div>
          ))}</section>
      )}
      {s.reviews && <section><h3 className="underline-pen">오답 복습</h3><p>복습 {s.reviews.done}회 · 통과 {s.reviews.passed} · 남은 문항 {s.reviews.waiting}</p></section>}
      {s.exams?.length > 0 && <section><h3 className="underline-pen">시험 일정</h3><ul className="plain">{s.exams.map((e: any, i: number) => <li key={i}>{kst(e.at)} {e.title}</li>)}</ul></section>}
      {r.comment && <section className="lined-paper" style={{ padding: "10px 14px" }}><h3>선생님 총평</h3><p className="pen" style={{ whiteSpace: "pre-wrap", lineHeight: "28px" }}>{r.comment}</p></section>}
    </div>
  );
}
