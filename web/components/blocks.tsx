"use client";
// Block renderers. Every block reads its data through its module's read tool and acts through real tools.
import { useCallback, useEffect, useState } from "react";
import { post, tool } from "@/lib/studio-api";
import type { Block } from "@/lib/studio-types";

type Ctx = { ws: string | null; role?: string };
type R = { block: Block; ctx: Ctx; onChanged?: () => void };

function useData<T = any>(ctx: Ctx, name: string, input: object, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!ctx.ws) { setErr("로그인한 사람에게만 보여요."); return; }
    tool<T>(ctx.ws, name, input).then((o) => { setData(o.output); setErr(null); }).catch((e) => setErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.ws, name, JSON.stringify(input), ...deps]);
  useEffect(load, [load]);
  return { data, err, reload: load };
}

const kst = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const todayKST = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const Status = ({ s }: { s: string }) => s === "active" ? <span className="check">✓</span> : <span className="tag">{s === "paused" ? "휴원" : "퇴원"}</span>;

function Frame({ title, children, err }: { title?: string; children?: React.ReactNode; err?: string | null }) {
  return (
    <div className="bview">
      {title ? <h3 className="underline-pen">{title}</h3> : null}
      {err ? <p className="muted">{err}</p> : children}
    </div>
  );
}

function Roster({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "students.roster", { show: block.props.show ?? "active" }, []);
  return (
    <Frame title={block.props.title ?? "학생"} err={err}>
      {data && (
        <>
          <p className="muted small">재원 {data.counts.active} · 휴원 {data.counts.paused} · 퇴원 {data.counts.left}</p>
          <ul style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
            {data.items.map((s: any) => (
              <li key={s.id} className="spread" style={{ padding: "4px 0", borderBottom: "1px dotted var(--line)" }}>
                <span><Status s={s.status} /> {s.name} <span className="muted small">{s.grade} {s.school}</span></span>
              </li>
            ))}
            {!data.items.length && <li className="muted">아직 학생이 없어요.</li>}
          </ul>
        </>
      )}
    </Frame>
  );
}

function MeCard({ ctx }: R) {
  const { data, err } = useData<any>(ctx, "students.me", {}, []);
  const s = data?.students?.[0];
  return <Frame title="내 정보" err={err}>{s ? <p>{s.name} <span className="muted">{s.grade} {s.school}</span></p> : <p className="muted">연결된 학생 정보가 없어요.</p>}</Frame>;
}

function Month({ block, ctx }: R) {
  const t = todayKST();
  const [y, m] = t.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const { data, err } = useData<any>(ctx, "calendar.range", { start: `${y}-${String(m).padStart(2, "0")}-01`, days }, []);
  const byDay: Record<number, any[]> = {};
  (data?.items || []).forEach((e: any) => {
    const d = new Date(new Date(e.starts_at).getTime() + 9 * 3600e3);
    if (d.getUTCMonth() === m - 1) (byDay[d.getUTCDate()] ||= []).push(e);
  });
  const lead = first.getUTCDay();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const today = Number(t.slice(8));
  return (
    <Frame title={block.props.title ?? `${m}월`} err={err}>
      <table className="cal">
        <thead><tr>{"일월화수목금토".split("").map((d) => <th key={d}>{d}</th>)}</tr></thead>
        <tbody>
          {Array.from({ length: cells.length / 7 }, (_, w) => (
            <tr key={w}>{cells.slice(w * 7, w * 7 + 7).map((d, i) => (
              <td key={i} className={d === today ? "today" : ""}>
                {d && <><div className="d">{d}</div>{(byDay[d] || []).map((e) => <div key={e.id} className="ev" title={e.title}>{e.kind === "lesson" ? "● " : "· "}{e.title}</div>)}</>}
              </td>
            ))}</tr>
          ))}
        </tbody>
      </table>
    </Frame>
  );
}

function Agenda({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "calendar.range", { start: todayKST(), days: block.props.days ?? 7 }, []);
  return (
    <Frame title={block.props.title ?? "다가오는 일정"} err={err}>
      {data && (data.items.length ? (
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {data.items.map((e: any) => (
            <li key={e.id} style={{ padding: "5px 0", borderBottom: "1px dotted var(--line)" }}>
              <span className="muted small" style={{ display: "inline-block", width: 120 }}>{kst(e.starts_at)}</span>
              {e.kind === "exam" ? <span className="circle-mark">{e.title}</span> : e.title}
            </li>
          ))}
        </ul>
      ) : <p className="muted">일정이 없어요.</p>)}
    </Frame>
  );
}

function Dday({ block }: R) {
  const date = block.props.date ?? "2027-11-18";
  const n = Math.round((Date.parse(date) - Date.parse(todayKST())) / 86400e3);
  return (
    <Frame title={block.props.title ?? "수능"}>
      <div className="dday">{n > 0 ? `D-${n}` : n === 0 ? "D-DAY" : `D+${-n}`}</div>
      <p className="muted small">{date}</p>
    </Frame>
  );
}

function Checklists({ block, ctx }: R) {
  const { data, err, reload } = useData<any>(ctx, "checklist.open", {}, []);
  const [busy, setBusy] = useState(false);
  const tick = async (list: string, item: string) => {
    if (!ctx.ws || busy) return;
    setBusy(true);
    try { await tool(ctx.ws, "checklist.item_check", { list_id: list, item_id: item }); reload(); } finally { setBusy(false); }
  };
  return (
    <Frame title={block.props.title ?? "할 일"} err={err}>
      {data && (data.items.length ? data.items.map((l: any) => (
        <div key={l.id} style={{ marginBottom: 10 }}>
          <div className="spread small"><b>{l.title}</b><span className="muted">{l.done_count}/{l.total}{l.due ? ` · ~${l.due.slice(5)}` : ""}</span></div>
          {l.items.filter((i: any) => !(block.props.hide_done && i.done)).map((i: any) => (
            <button key={i.id} className="checkrow" onClick={() => tick(l.id, i.id)} disabled={busy}>
              <span className="checkbox">{i.done ? "✓" : "○"}</span>
              <span className={i.done ? "done-text" : ""}>{i.text}</span>
            </button>
          ))}
        </div>
      )) : <p className="muted">할 일이 없어요.</p>)}
    </Frame>
  );
}

function Memos({ block, ctx }: R) {
  const { data, err, reload } = useData<any>(ctx, "memo.board", { limit: block.props.limit ?? 10 }, []);
  const [text, setText] = useState("");
  const add = async () => {
    if (!ctx.ws || !text.trim()) return;
    await tool(ctx.ws, "memo.memo_create", { body: text.trim() });
    setText("");
    reload();
  };
  return (
    <Frame title={block.props.title ?? "메모"} err={err}>
      {data && (
        <>
          {data.items.map((m: any) => (
            <p key={m.id} style={{ padding: "6px 0", borderBottom: "1px dotted var(--line)", whiteSpace: "pre-wrap" }}>
              {m.pinned ? <span className="hl">{m.body}</span> : m.body}
            </p>
          ))}
          <div className="row" style={{ marginTop: 8 }}>
            <input className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder="메모 남기기" onKeyDown={(e) => e.key === "Enter" && add()} />
            <button className="btn" onClick={add}>추가</button>
          </div>
        </>
      )}
    </Frame>
  );
}

function fmt(sec: number) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function StudyTimer({ block, ctx }: R) {
  const { data, err, reload } = useData<any>(ctx, "timer.summary", { days: 1 }, []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const running = data?.running;
  const act = async (name: string) => { if (ctx.ws) { await tool(ctx.ws, name, name === "timer.start" ? { label: "공부" } : {}); reload(); } };
  const elapsed = running ? Math.max(0, Math.floor((now - Date.parse(running.started_at)) / 1000)) : 0;
  const goal = data?.goal_minutes || 0;
  const today = (data?.today_minutes || 0) + Math.floor(elapsed / 60);
  return (
    <Frame title={block.props.title ?? "공부 타이머"} err={err}>
      {data && (
        <div className="col">
          <div className="big-time">{fmt(elapsed)}</div>
          <button className={`btn ${running ? "pen" : "primary"}`} onClick={() => act(running ? "timer.stop" : "timer.start")}>{running ? "멈추기" : "시작"}</button>
          <p className="small">오늘 {today}분 {goal ? <>/ 목표 {goal}분 {today >= goal ? <span className="check">✓</span> : null}</> : null}</p>
          {goal ? <div className="bar"><i style={{ width: `${Math.min(100, (today / goal) * 100)}%` }} /></div> : null}
        </div>
      )}
    </Frame>
  );
}

function Week({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "timer.summary", { days: 7 }, []);
  const max = Math.max(60, ...(data?.days || []).map((d: any) => d.minutes));
  return (
    <Frame title={block.props.title ?? "이번 주 공부 시간"} err={err}>
      {data && (
        <div className="week">
          {data.days.map((d: any) => (
            <div key={d.date}><span>{d.minutes || ""}</span><i style={{ height: `${(d.minutes / max) * 50}px` }} /><span>{"일월화수목금토"[new Date(d.date).getUTCDay()]}</span></div>
          ))}
        </div>
      )}
    </Frame>
  );
}

// ---------------------------------------------------------------- EDUCATION blocks

function BankStats({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "bank.stats", {}, []);
  return (
    <Frame title={block.props.title ?? "문제은행"} err={err}>
      {data && <>
        <p><b>{data.total}</b>문항 {data.unverified ? <span className="pen small">· 정답 확인 필요 {data.unverified}</span> : <span className="check small">✓ 정답 모두 확인</span>}</p>
        <ul className="plain">{data.units.slice(0, 8).map((u: any) => <li key={u.unit} className="spread"><span>{u.unit}</span><span className="muted">{u.count}</span></li>)}</ul>
        {ctx.ws && <a className="small" href={`/w/${ctx.ws}/edu`}>문제은행 열기 →</a>}
      </>}
    </Frame>
  );
}

const Score = ({ a }: { a: any }) => a.status === "graded"
  ? <span className="pen">{a.score != null ? `${a.score}/${a.total}점` : "채점 끝"}{a.wrong_count ? ` · ✗${a.wrong_count}` : ""}</span>
  : a.status === "submitted" ? <span className="muted">채점 중</span> : <span className="muted">{a.due ? `~${a.due.slice(5).replace("-", "/")}` : "미제출"}</span>;

function SolveTodo({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "solve.list", {}, []);
  const rows = (data?.items || []).slice(0, 8);
  return (
    <Frame title={block.props.title ?? "풀 과제"} err={err}>
      <ul className="plain">
        {rows.map((a: any) => (
          <li key={a.id} className="spread">
            <a href={`/w/${ctx.ws}/solve/${a.id}`}>{a.status === "assigned" ? "○" : <span className="check">✓</span>} {a.title}</a>
            <Score a={a} />
          </li>
        ))}
        {data && !rows.length && <li className="muted">내준 과제가 없어요.</li>}
      </ul>
    </Frame>
  );
}

function SolveRecent({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "solve.list", {}, []);
  const rows = (data?.items || []).filter((a: any) => a.status !== "assigned")
    .sort((a: any, b: any) => (b.submitted_at || "").localeCompare(a.submitted_at || "")).slice(0, 8);
  return (
    <Frame title={block.props.title ?? "최근 제출"} err={err}>
      <ul className="plain">
        {rows.map((a: any) => (
          <li key={a.id} className="spread"><a href={`/w/${ctx.ws}/solve/${a.id}`}>{a.title}</a><Score a={a} /></li>
        ))}
        {data && !rows.length && <li className="muted">아직 제출이 없어요.</li>}
      </ul>
    </Frame>
  );
}

function FixToday({ block, ctx, onChanged }: R) {
  const { data, err, reload } = useData<any>(ctx, "fix.due", {}, []);
  const [msg, setMsg] = useState("");
  const answer = async (id: string, v: string) => {
    try { const o = await tool(ctx.ws!, "fix.result", { id, answer: v }); setMsg(o.summary); reload(); onChanged?.(); }
    catch (e: any) { setMsg(e.message); }
  };
  return (
    <Frame title={block.props.title ?? "오늘 복습"} err={err}>
      {data && !data.count && <p className="muted"><span className="check">✓</span> 오늘 복습할 문제가 없어요.</p>}
      {(data?.items || []).slice(0, 6).map((r: any) => (
        <div key={r.id} className="fix-row">
          <p className="small muted">{r.item?.source} {r.item?.no ? `${r.item.no}번` : ""} · {r.item?.unit} · {r.step + 1}회차</p>
          {r.item?.file_id && <img className="qimg" src={`/api/w/${ctx.ws}/files/${r.item.file_id}`} alt="문항" />}
          {ctx.role === "student" && (r.item?.form === "choice"
            ? <div className="row">{Array.from({ length: r.item.choices || 5 }, (_, i) => <button key={i} className="btn small" onClick={() => answer(r.id, String(i + 1))}>{"①②③④⑤⑥⑦⑧⑨⑩"[i]}</button>)}</div>
            : <form className="row" onSubmit={(e) => { e.preventDefault(); answer(r.id, String(new FormData(e.currentTarget).get("a") || "")); }}>
                <input className="field" name="a" placeholder="답" style={{ width: 120 }} /><button className="btn small">확인</button></form>)}
        </div>
      ))}
      {msg && <p className="pen small">{msg}</p>}
    </Frame>
  );
}

function ReportLatest({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "report.report_list", {}, []);
  const rows = [...(data?.items || [])].sort((a: any, b: any) => b.end.localeCompare(a.end)).slice(0, 5);
  return (
    <Frame title={block.props.title ?? "최근 리포트"} err={err}>
      <ul className="plain">
        {rows.map((r: any) => (
          <li key={r.id} className="spread">
            <a href={`/w/${ctx.ws}/report/${r.id}`}>{r.start.slice(5).replace("-", "/")}~{r.end.slice(5).replace("-", "/")} 리포트</a>
            {r.published_at ? <span className="check small">✓ 공유됨</span> : <span className="muted small">작성 중</span>}
          </li>
        ))}
        {data && !rows.length && <li className="muted">아직 리포트가 없어요.</li>}
      </ul>
    </Frame>
  );
}

function ClassRecent({ block, ctx }: R) {
  const { data, err } = useData<any>(ctx, "class.lesson_list", { limit: block.props.limit ?? 6 }, [block.props.limit]);
  const rows = data?.items || [];
  return (
    <Frame title={block.props.title ?? "수업 자료실"} err={err}>
      <ul className="plain">
        {rows.map((l: any) => (
          <li key={l.id} className="spread">
            <a href={`/w/${ctx.ws}/class/${l.id}`}>{l.date.slice(5).replace("-", "/")} {l.title}</a>
            <span className="muted small">자료 {l.files.length}{l.strokes ? ` · 판서 ✓` : ""}</span>
          </li>
        ))}
        {data && !rows.length && <li className="muted">아직 공개된 수업이 없어요.</li>}
      </ul>
      <a className="small" href={`/w/${ctx.ws}/class`}>전체 보기 →</a>
    </Frame>
  );
}

// ---------------------------------------------------------------- PERSONAL AI blocks

const MARK: Record<string, string> = { assignment: "□", event: "◷", review: "✗", checklist: "□", study: "◔", grade: "✎", late: "!", report: "▤", suggestion: "?" };

function CoachToday({ block, ctx, onChanged }: R) {
  const { data, err, reload } = useData<any>(ctx, "coach.today", {}, []);
  const [msg, setMsg] = useState("");
  const run = async (a: any) => {
    try { const o = await tool(ctx.ws!, a.tool, a.input); setMsg(o.summary); reload(); onChanged?.(); } catch (e: any) { setMsg(e.message); }
  };
  const href = (l: string) => l.startsWith("#") ? undefined : `/w/${ctx.ws}/${l}`;
  return (
    <Frame title={block.props.title ?? (ctx.role && ["owner", "teacher", "assistant"].includes(ctx.role) ? "오늘 챙길 것" : "오늘")} err={err}>
      {data && (
        <div data-testid="coach-today">
          {data.notes?.length > 0 && <p className="small" style={{ marginBottom: 6 }}>{data.notes.map((n: any) => <span key={n.id} className="hl" style={{ marginRight: 6 }}>{n.body}</span>)}</p>}
          <ol className="today">
            {data.items.map((it: any, i: number) => (
              <li key={i} className={it.rank === 0 ? "urgent" : ""}>
                <span className="mk">{MARK[it.kind] || "·"}</span>
                <span className="tx">{it.link && href(it.link) ? <a href={href(it.link)}>{it.title}</a> : it.title}
                  {it.why ? <span className="muted small"> {it.why}</span> : null}</span>
                {it.action && <button className="btn small" onClick={() => run(it.action)}>{it.action.tool === "timer.start" ? "시작" : "하기"}</button>}
              </li>
            ))}
          </ol>
          {!data.items.length && <p><span className="check">✓</span> 오늘은 급한 일이 없어요.</p>}
          {msg && <p className="pen small">{msg}</p>}
        </div>
      )}
    </Frame>
  );
}

function CoachSuggestions({ block, ctx, onChanged }: R) {
  const { data, err, reload } = useData<any>(ctx, "coach.suggestions", {}, []);
  const [msg, setMsg] = useState("");
  const [undoId, setUndoId] = useState<string | null>(null);
  const act = async (name: string, input: object) => {
    try {
      const o = await tool(ctx.ws!, name, input);
      setMsg(o.summary); setUndoId(o.undoable ? o.run_id : null); reload(); onChanged?.();
    } catch (e: any) { setMsg(e.message); }
  };
  return (
    <Frame title={block.props.title ?? "AI 제안"} err={err}>
      <div data-testid="suggestions" id="suggestions">
        {(data?.items || []).map((c: any) => (
          <div key={c.id} className="sugg">
            <p><b>{c.title}</b></p>
            {c.why && <p className="muted small">{c.why}</p>}
            <div className="row" style={{ marginTop: 6 }}>
              <button className="btn small primary" onClick={() => act("coach.suggestion_accept", { id: c.id })}>{c.kind === "promote" ? "자동화 켜기" : "그렇게 하기"}</button>
              <button className="btn ghost small" onClick={() => act("coach.suggestion_dismiss", { id: c.id })}>넘기기</button>
            </div>
          </div>
        ))}
        {data && !data.items.length && <p className="muted">지금은 제안이 없어요.</p>}
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn ghost small" onClick={() => act("coach.suggest_scan", {})}>다시 살펴보기</button>
          {msg && <span className="pen small">{msg}</span>}
          {undoId && <button className="btn ghost small" onClick={async () => { await post(`/w/${ctx.ws}/runs/${undoId}/undo`); setUndoId(null); setMsg("되돌렸어요."); reload(); onChanged?.(); }}>되돌리기</button>}
        </div>
      </div>
    </Frame>
  );
}

// AIMON screen parts (the existing AIMON components, unchanged) in a same-origin frame that grows to fit.
function AimonBlock({ block, ctx }: R) {
  const name = block.type.slice("aimon.".length);
  const full = name.endsWith("_app");
  const [h, setH] = useState(full ? 860 : 240);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.origin === location.origin && e.data?.aimonEmbed === name && typeof e.data.h === "number") setH(Math.max(80, e.data.h));
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [name]);
  if (!ctx.ws) return <Frame title={(block.props as any)?.title}><p className="muted">로그인한 사람에게만 보여요.</p></Frame>;
  return (
    <div className="bview aimon-block" data-block={block.type}>
      {(block.props as any)?.title ? <h3 className="underline-pen">{(block.props as any).title}</h3> : null}
      <iframe title={block.type} src={`/v2/embed/${name}?ws=${encodeURIComponent(ctx.ws)}`}
        style={{ width: "100%", height: full ? Number((block.props as any)?.height) || 860 : h, border: 0, display: "block" }} />
    </div>
  );
}

const RENDER: Record<string, (r: R) => React.ReactElement> = {
  "aimon.home_focus": AimonBlock,
  "aimon.week": AimonBlock,
  "aimon.tasks": AimonBlock,
  "aimon.class_boards": AimonBlock,
  "aimon.student_app": AimonBlock,
  "aimon.teacher_app": AimonBlock,
  "students.roster": Roster,
  "students.me_card": MeCard,
  "calendar.month": Month,
  "calendar.agenda": Agenda,
  "calendar.dday": Dday,
  "checklist.today": Checklists,
  "memo.board": Memos,
  "timer.study": StudyTimer,
  "timer.week": Week,
  "bank.stats": BankStats,
  "solve.todo": SolveTodo,
  "solve.recent": SolveRecent,
  "fix.today": FixToday,
  "report.latest": ReportLatest,
  "class.recent": ClassRecent,
  "coach.today": CoachToday,
  "coach.suggestions": CoachSuggestions,
};

export function BlockView(r: R) {
  const C = RENDER[r.block.type];
  if (!C) return <Frame title={r.block.type}><p className="muted">이 블록은 아직 화면이 없어요.</p></Frame>;
  return <C {...r} />;
}

export const renderable = (type: string) => type in RENDER;
