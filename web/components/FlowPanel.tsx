"use client";
// Automations: recipe form → spec.flows (same JSON Patch path as blocks and the agent), node view, on/off, run, approvals.
import { useCallback, useEffect, useMemo, useState } from "react";
import SchemaForm from "@/components/SchemaForm";
import { tool } from "@/lib/studio-api";
import type { Op } from "@/lib/patch";
import type { ModuleManifest, Spec } from "@/lib/studio-types";

const DAYS = "일월화수목금토일";
const EVENT_KO: Record<string, string> = {
  "grade.graded": "채점이 끝나면", "solve.submitted": "학생이 제출하면", "solve.assigned": "학습지를 내주면",
  "students.student_created": "학생을 등록하면", "fix.reviewed": "복습 결과가 나오면", "report.built": "리포트를 만들면",
  "checklist.list_completed": "체크리스트를 다 하면", "timer.stopped": "공부 타이머가 끝나면",
};
const STATUS: Record<string, [string, string]> = {
  done: ["✓", "check"], failed: ["✗", "x-mark"], waiting: ["…", "pen"], skipped: ["–", "muted"], rejected: ["↺", "muted"], running: ["…", "muted"],
};

export function describeCron(c: string) {
  const [mi, h, dom, , dow] = (c || "").split(" ");
  const when = dow && dow !== "*" && dom === "*" ? `매주 ${dow.split(",").map((d) => DAYS[Number(d)] || d).join("·")}요일` : dom && dom !== "*" ? `매달 ${dom}일` : "매일";
  return /^\d+$/.test(h) && /^\d+$/.test(mi) ? `${when} ${h.padStart(2, "0")}:${mi.padStart(2, "0")}` : `${when} (${c})`;
}
export const whenKo = (w: string) => w
  .replace(/len\(event\.wrong\)\s*>=\s*(\d+)/g, "틀린 문항 $1개 이상")
  .replace(/event\.score != null and event\.score < (\d+)/g, "점수 $1점 미만")
  .replace(/event\.score\s*<\s*(\d+)/g, "점수 $1점 미만")
  .replace(/ and /g, " 그리고 ").replace(/ or /g, " 또는 ");
const trig = (t: any) => t.kind === "schedule" ? describeCron(t.cron) : t.kind === "event" ? (EVENT_KO[t.event] || t.event) : "직접 실행할 때";

type Props = {
  slug: string; pid: string; spec: Spec; registry: ModuleManifest[]; installed: Set<string>;
  apply: (ops: Op[], message: string) => Promise<void>; onInstalled: () => Promise<void>; busy: boolean;
};

export default function FlowPanel({ slug, pid, spec, registry, installed, apply, onInstalled, busy }: Props) {
  const [recipes, setRecipes] = useState<any[]>([]);
  const [pick, setPick] = useState("");
  const [runs, setRuns] = useState<any[]>([]);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const flowTools = useMemo(() => registry.filter((m) => m.core ? !["core", "flow", "platform"].includes(m.id) : installed.has(m.id)).flatMap((m) => m.tools.filter((t) => t.flow && t.risk !== "read").map((t) => ({ ...t, moduleTitle: m.title }))), [registry, installed]);
  const events = useMemo(() => registry.filter((m) => installed.has(m.id)).flatMap((m) => m.events), [registry, installed]);
  const toolTitle = useMemo(() => Object.fromEntries(registry.flatMap((m) => m.tools.map((t) => [t.name, t.title]))), [registry]);

  const loadRuns = useCallback(async () => {
    setRuns((await tool(slug, "flow.runs", { project_id: pid, limit: 12 })).output.runs);
  }, [slug, pid]);
  useEffect(() => {
    tool(slug, "flow.recipes").then((o) => setRecipes(o.output.recipes)).catch((e) => setErr(e.message));
    loadRuns().catch(() => {});
  }, [slug, loadRuns]);

  const call = async (name: string, input: object, approved = false) => {
    setErr(""); setMsg("");
    try { const o = await tool(slug, name, input, { approved }); setMsg(o.summary); await loadRuns(); return o; }
    catch (e: any) { setErr(e.message); }
  };

  const addRecipe = async (params: Record<string, any>) => {
    setErr("");
    try {
      const r = recipes.find((x) => x.id === pick);
      let id = pick.replace(/_/g, "-");
      for (let n = 2; spec.flows.some((f) => f.id === id); n++) id = `${pick.replace(/_/g, "-")}-${n}`;
      const b = (await tool(slug, "flow.recipe_build", { recipe: pick, params, flow_id: id })).output;
      let changed = false;
      for (const m of b.modules as string[]) if (!installed.has(m)) { await tool(slug, "core.module_install", { module_id: m }); changed = true; }
      if (changed) await onInstalled();
      const ops: Op[] = (b.modules as string[]).filter((m) => !spec.modules[m]).map((m) => ({ op: "add", path: `/modules/${m}`, value: { settings: {} } }));
      ops.push({ op: "add", path: "/flows/-", value: b.flow });
      await apply(ops, `자동화 추가: ${b.flow.name}`);
      setPick("");
      setMsg(`'${r?.title}' 자동화를 켰어요.`);
    } catch (e: any) { setErr(e.message); }
  };

  const recipe = recipes.find((x) => x.id === pick);
  return (
    <div className="stack" data-testid="flows">
      {err && <p className="err">{err}</p>}
      {msg && <p className="pen small" data-testid="flow-msg">{msg}</p>}
      {spec.flows.map((f, i) => (
        <div key={f.id} className="flow-card">
          <div className="spread">
            <b>{f.name}</b>
            <label className="small row" style={{ gap: 4 }}>
              <input type="checkbox" checked={f.enabled} disabled={busy}
                onChange={(e) => apply([{ op: "replace", path: `/flows/${i}/enabled`, value: e.target.checked }], `자동화 ${e.target.checked ? "켜기" : "끄기"}: ${f.name}`)} />
              {f.enabled ? "켜짐" : "꺼짐"}
            </label>
          </div>
          <ol className="nodes">
            <li className="node trig"><TriggerEdit flow={f} events={events} onSave={(t) => apply([{ op: "replace", path: `/flows/${i}/trigger`, value: t }], `자동화 시작 조건 변경: ${f.name}`)} /></li>
            {f.steps.map((s: any, j: number) => (
              <li key={s.id} className="node" data-testid="node">
                <div className="spread">
                  <span>{s.for_each ? <span className="muted small">{s.for_each === "students.active" ? "재원생마다 " : "각각 "}</span> : null}{toolTitle[s.tool] || s.tool}</span>
                  <span className="row" style={{ gap: 2 }}>
                    <button className="btn ghost small" title="위로" disabled={j === 0 || busy} onClick={() => apply([{ op: "move", from: `/flows/${i}/steps/${j}`, path: `/flows/${i}/steps/${j - 1}` }], "자동화 단계 순서 변경")}>↑</button>
                    <button className="btn ghost small" title="아래로" disabled={j === f.steps.length - 1 || busy} onClick={() => apply([{ op: "move", from: `/flows/${i}/steps/${j}`, path: `/flows/${i}/steps/${j + 1}` }], "자동화 단계 순서 변경")}>↓</button>
                    <button className="btn ghost small" title="빼기" disabled={busy} onClick={() => apply([{ op: "remove", path: `/flows/${i}/steps/${j}` }], `자동화 단계 빼기: ${toolTitle[s.tool] || s.tool}`)}>×</button>
                  </span>
                </div>
                <WhenEdit value={s.when || ""} onSave={(v) => apply([{ op: s.when !== undefined && s.when !== null ? "replace" : "add", path: `/flows/${i}/steps/${j}/when`, value: v || null }], "자동화 조건 변경")} />
              </li>
            ))}
            <li className="node add"><StepAdd tools={flowTools} onAdd={(tool, input) => {
              const mod = tool.split(".")[0];
              const ops: Op[] = [];
              if (!spec.modules[mod] && !registry.find((m) => m.id === mod)?.core) ops.push({ op: "add", path: `/modules/${mod}`, value: { settings: {} } });
              let n = f.steps.length + 1;
              while (f.steps.some((x: any) => x.id === `s${n}`)) n++;
              ops.push({ op: "add", path: `/flows/${i}/steps/-`, value: { id: `s${n}`, tool, input } });
              return apply(ops, `자동화 단계 추가: ${toolTitle[tool] || tool}`);
            }} /></li>
          </ol>
          <div className="row">
            <button className="btn small" onClick={() => call("flow.run", { project_id: pid, flow_id: f.id })}>지금 실행</button>
            <button className="btn ghost small" disabled={busy} onClick={() => apply([{ op: "remove", path: `/flows/${i}` }], `자동화 삭제: ${f.name}`)}>삭제</button>
          </div>
        </div>
      ))}
      {!spec.flows.length && <p className="muted small">아직 자동화가 없어요. 아래 레시피로 시작해 보세요.</p>}

      <button className="btn small" disabled={busy} onClick={() => {
        let n = spec.flows.length + 1;
        while (spec.flows.some((f) => f.id === `flow-${n}`)) n++;
        apply([{ op: "add", path: "/flows/-", value: { id: `flow-${n}`, name: `새 자동화 ${n}`, enabled: false, trigger: { kind: "manual" }, steps: [] } }], "빈 자동화 추가");
      }}>빈 자동화 만들기</button>
      <div className="rule" />
      <h3>레시피로 추가</h3>
      <select className="field" value={pick} onChange={(e) => setPick(e.target.value)} data-testid="recipe">
        <option value="">고르기…</option>
        {recipes.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
      </select>
      {recipe && <>
        <p className="muted small">{recipe.about}</p>
        <SchemaForm key={recipe.id} schema={recipe.params} value={{}} onSave={addRecipe} saving={busy} fresh submitLabel="이 자동화 켜기" />
      </>}

      <div className="rule" />
      <div className="spread"><h3>실행 기록</h3><button className="btn ghost small" onClick={loadRuns}>새로고침</button></div>
      {runs.map((r) => (
        <div key={r.id} className="hist-item" data-testid="flow-run">
          <span className={STATUS[r.status]?.[1]}>{STATUS[r.status]?.[0]}</span> <b>{r.flow_name}</b>{" "}
          <span className="muted">{r.trigger === "schedule" ? "예약" : r.trigger === "event" ? "이벤트" : "직접"} · {new Date(r.created_at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
          <ul className="plain small">{r.steps.map((s: any, i: number) => <li key={i}>{s.status === "done" ? "✓" : s.status === "failed" ? "✗" : "–"} {s.summary || s.error || toolTitle[s.tool] || s.tool}</li>)}</ul>
          {r.status === "waiting" && (
            <div className="row">
              <span className="pen small">'{r.waiting.title}' {r.waiting.count}건 — 되돌릴 수 없어서 승인이 필요해요.</span>
              <button className="btn primary small" onClick={() => call("flow.approve", { id: r.id }, true)}>승인</button>
              <button className="btn ghost small" onClick={() => call("flow.reject", { id: r.id })}>거절</button>
            </div>
          )}
        </div>
      ))}
      {!runs.length && <p className="muted small">아직 실행된 적이 없어요.</p>}
    </div>
  );
}

function WhenEdit({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input className="field small" style={{ marginTop: 4, fontSize: "0.75rem", padding: "3px 6px" }} value={v} placeholder="조건 (예: len(event.wrong) >= 3) — 비우면 항상"
      title={value ? whenKo(value) : ""} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v.trim())}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
  );
}

function TriggerEdit({ flow, events, onSave }: { flow: any; events: string[]; onSave: (t: any) => void }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(flow.trigger.kind);
  const [ev, setEv] = useState(flow.trigger.event || events[0] || "");
  const [cron, setCron] = useState(flow.trigger.cron || "0 21 * * 0");
  if (!open) return <span style={{ cursor: "pointer" }} onClick={() => setOpen(true)} title="눌러서 바꾸기">{trig(flow.trigger)}</span>;
  return (
    <div className="col" style={{ gap: 4 }}>
      <select className="field" value={kind} onChange={(e) => setKind(e.target.value)}>
        <option value="manual">직접 실행할 때</option><option value="event">무슨 일이 생기면</option><option value="schedule">정해진 시간에</option>
      </select>
      {kind === "event" && <select className="field" value={ev} onChange={(e) => setEv(e.target.value)}>{events.map((x) => <option key={x} value={x}>{EVENT_KO[x] || x}</option>)}</select>}
      {kind === "schedule" && <input className="field" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="분 시 일 월 요일 (예: 0 21 * * 0)" />}
      {kind === "schedule" && <span className="muted small">{describeCron(cron)}</span>}
      <div className="row">
        <button className="btn small primary" onClick={() => { setOpen(false); onSave(kind === "event" ? { kind, event: ev } : kind === "schedule" ? { kind, cron } : { kind }); }}>저장</button>
        <button className="btn ghost small" onClick={() => setOpen(false)}>취소</button>
      </div>
    </div>
  );
}

function StepAdd({ tools, onAdd }: { tools: any[]; onAdd: (tool: string, input: any) => Promise<void> }) {
  const [name, setName] = useState("");
  const t = tools.find((x) => x.name === name);
  return (
    <div className="col" style={{ gap: 4 }}>
      <select className="field" value={name} onChange={(e) => setName(e.target.value)} data-testid="step-tool">
        <option value="">+ 단계 추가…</option>
        {tools.map((x) => <option key={x.name} value={x.name}>{x.moduleTitle} · {x.title}</option>)}
      </select>
      {t && <>
        <p className="muted small">값 칸에 {"{{event.subject_id}}"}, {"{{today}}"}, {"{{days_ago_6}}"} 같은 자리표시를 쓸 수 있어요.</p>
        <SchemaForm key={t.name} schema={t.input_schema} value={{}} fresh submitLabel="단계 넣기" onSave={async (v) => { await onAdd(t.name, v); setName(""); }} />
      </>}
    </div>
  );
}
