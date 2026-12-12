"use client";
// "말로 하기": request → plan card (real preview) → 실행 (approval) → undo all. Same tools as every button.
import { useState } from "react";
import { post } from "@/lib/studio-api";

type Step = { tool: string; input: any; title: string; risk: string | null };
type PlanOut = {
  text: string; understood: boolean; summary: string; source: string;
  steps: Step[]; questions: { kind: string; message: string; options: { id: string; name: string }[] }[];
  preview: { summary: string }[]; error: { code: string; message: string } | null;
};

export default function AgentBox({ ws, projectId, pageId, onDone, compact, hint }: {
  hint?: string;
  ws: string; projectId?: string; pageId?: string; onDone?: () => void; compact?: boolean;
}) {
  const [text, setText] = useState("");
  const [plan, setPlan] = useState<PlanOut | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ msg: string; runIds: string[] } | null>(null);
  const [err, setErr] = useState("");

  const ask = async (t: string) => {
    if (!t.trim()) return;
    setBusy(true); setErr(""); setDone(null);
    try { setPlan(await post<PlanOut>(`/w/${ws}/agent/plan`, { text: t, project_id: projectId, page_id: pageId })); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const run = async () => {
    if (!plan) return;
    setBusy(true); setErr("");
    try {
      const r = await post<{ results: { summary: string }[]; run_ids: string[] }>(`/w/${ws}/agent/execute`, { text: plan.text, steps: plan.steps });
      setDone({ msg: r.results.map((x) => x.summary).filter(Boolean).join(" · ") || "했어요.", runIds: r.run_ids });
      setPlan(null); setText("");
      onDone?.();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const undoAll = async () => {
    if (!done) return;
    setBusy(true);
    try { await post(`/w/${ws}/runs/undo`, { run_ids: done.runIds }); setDone(null); onDone?.(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="sheet" style={{ padding: compact ? 10 : 16 }} data-testid="agent">
      <form className="row" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <input className="field" value={text} onChange={(e) => setText(e.target.value)} disabled={busy}
          placeholder={hint ? hint : projectId ? "예: 학생용 페이지 만들어줘 / 모눈 종이로 바꿔줘" : "예: 윤지 내일 7시 수업 추가 / 윤지 숙제: 올림포스 82~86, 오답노트"} />
        <button className="btn primary" disabled={busy} style={{ whiteSpace: "nowrap" }}>{busy ? "…" : "말하기"}</button>
      </form>
      {err && <p className="err" style={{ marginTop: 8 }}>{err}</p>}
      {plan && (
        <div style={{ marginTop: 10 }}>
          {!plan.understood && !plan.questions.length && <p className="muted">{plan.summary || "이해하지 못했어요. 조금 다르게 말해 주세요."}</p>}
          {plan.questions.map((q, i) => (
            <div key={i} className="row" style={{ flexWrap: "wrap" }}>
              <span className="pen">?</span> {q.message}
              {q.options.map((o) => (
                <button key={o.id} className="btn small" onClick={() => {
                  const given = o.name.slice(1);
                  const t2 = plan.text.includes(o.name) ? plan.text : plan.text.replace(given, o.name);
                  setText(t2); ask(t2);
                }}>{o.name}</button>
              ))}
            </div>
          ))}
          {plan.steps.length > 0 && (
            <>
              <p className="small muted" style={{ marginBottom: 4 }}>이렇게 할게요{plan.source === "llm" ? " (AI 제안)" : ""}:</p>
              <ol style={{ margin: "0 0 8px", paddingLeft: 20 }} className="small">
                {plan.steps.map((s, i) => (
                  <li key={i} style={{ padding: "2px 0" }}>
                    {s.title} {s.risk === "irreversible" ? <span className="x-mark">되돌릴 수 없음</span> : null}
                    {plan.preview[i]?.summary && !s.tool.startsWith("core.") && !s.title.includes(plan.preview[i].summary) ? <span className="muted"> — {plan.preview[i].summary}</span> : null}
                  </li>
                ))}
              </ol>
              {plan.error ? <p className="err">실행하면 막혀요: {plan.error.message}</p> : null}
              <div className="row">
                <button className="btn primary small" disabled={busy || !!plan.error} onClick={run}>실행</button>
                <button className="btn ghost small" onClick={() => setPlan(null)}>취소</button>
              </div>
            </>
          )}
        </div>
      )}
      {done && (
        <p className="small" style={{ marginTop: 8 }}>
          <span className="check">✓</span> {done.msg}{" "}
          {done.runIds.length > 0 && <button className="btn ghost small" onClick={undoAll} disabled={busy}>전부 되돌리기</button>}
        </p>
      )}
    </div>
  );
}
