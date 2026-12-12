"use client";
// Start a system from a template (built-in, ours, or another channel's public one). One click = one undoable batch.
import { useEffect, useState } from "react";
import { tool } from "@/lib/studio-api";

const AUD: Record<string, string> = { teacher: "강사", student: "학생", parent: "학부모", public: "공개" };

export default function TemplatePicker({ ws, onStarted }: { ws: string; onStarted: (o: any) => void }) {
  const [list, setList] = useState<any[]>([]);
  const [pick, setPick] = useState<any>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => tool(ws, "platform.template_list").then((o) => setList(o.output.templates)).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [ws]);
  return (
    <div className="stack" data-testid="templates">
      <div className="tpl-grid">
        {list.map((t) => (
          <button key={t.id || t.key} className={`tpl${pick === t ? " on" : ""}`} onClick={() => setPick(t)}>
            <b>{t.name}</b> {t.builtin ? <span className="tag">기본</span> : t.mine ? <span className="tag">우리 채널</span> : <span className="tag">공개</span>}
            <p className="muted small">{t.description}</p>
            <p className="small">{t.pages.map((p: any) => `${AUD[p.audience]} '${p.title}'`).join(" · ")}</p>
            {t.flows.length > 0 && <p className="small muted">자동화: {t.flows.join(", ")}</p>}
          </button>
        ))}
      </div>
      {pick && (
        <form className="row" onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBusy(true); setErr("");
          try {
            const o = await tool(ws, "platform.project_from_template", { ...(pick.builtin ? { key: pick.key } : { template_id: pick.id }), name: f.get("name"), slug: f.get("slug") });
            setPick(null); onStarted(o);
          } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
        }}>
          <span><span className="check">✓</span> {pick.name}</span>
          <input className="field" name="name" defaultValue={pick.name} required style={{ maxWidth: 200 }} />
          <input className="field" name="slug" placeholder="주소 (예: g2)" required pattern="[a-z0-9][a-z0-9-]{1,39}" style={{ maxWidth: 160 }} />
          <button className="btn primary" disabled={busy}>이 템플릿으로 시작</button>
        </form>
      )}
      {err && <p className="err">{err}</p>}
    </div>
  );
}
