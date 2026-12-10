"use client";
// Automations: recipe form → spec.flows (same JSON Patch path as blocks and the agent), node view, on/off, run, approvals.
import { useCallback, useEffect, useMemo, useState } from "react";
import SchemaForm from "@/components/SchemaForm";
import { tool } from "@/lib/api";
import type { Op } from "@/lib/patch";
import type { ModuleManifest, Spec } from "@/lib/types";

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
            <li className="node trig">{trig(f.trigger)}</li>
            {f.steps.map((s: any) => (
              <li key={s.id} className="node">
                {s.for_each ? <span className="muted small">{s.for_each === "students.active" ? "재원생마다 " : "각각 "}</span> : null}
                {toolTitle[s.tool] || s.tool}
                {s.when ? <div className="muted small">조건: {whenKo(s.when)}</div> : null}
              </li>
            ))}
          </ol>
          <div className="row">
            <button className="btn small" onClick={() => call("flow.run", { project_id: pid, flow_id: f.id })}>지금 실행</button>
            <button className="btn ghost small" disabled={busy} onClick={() => apply([{ op: "remove", path: `/flows/${i}` }], `자동화 삭제: ${f.name}`)}>삭제</button>
          </div>
        </div>
      ))}
      {!spec.flows.length && <p className="muted small">아직 자동화가 없어요. 아래 레시피로 시작해 보세요.</p>}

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
