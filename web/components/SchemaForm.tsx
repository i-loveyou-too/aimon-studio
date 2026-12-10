"use client";
// Form generated from a block's props JSON Schema (from the Module Registry). No per-block form code.
import { useEffect, useState } from "react";

type Props = { schema: any; value: Record<string, any>; onSave: (v: Record<string, any>) => void; saving?: boolean; submitLabel?: string; fresh?: boolean };

function resolve(s: any, root: any): any {
  if (s?.$ref) return resolve(root.$defs?.[s.$ref.split("/").pop()], root);
  if (s?.anyOf) return resolve(s.anyOf.find((x: any) => x.type !== "null") || s.anyOf[0], root);
  return s || {};
}

export default function SchemaForm({ schema, value, onSave, saving, submitLabel, fresh }: Props) {
  const [draft, setDraft] = useState<Record<string, any>>(value);
  useEffect(() => setDraft(value), [JSON.stringify(value)]);
  const props = schema?.properties || {};
  const keys = Object.keys(props);
  if (!keys.length) return <p className="muted">설정할 항목이 없어요.</p>;
  const dirty = JSON.stringify(draft) !== JSON.stringify(value);
  return (
    <form className="col" onSubmit={(e) => { e.preventDefault(); onSave(draft); }}>
      {keys.map((k) => {
        const s = resolve(props[k], schema);
        const label = <>{props[k].title || k}{props[k].description ? <span className="muted small"> · {props[k].description}</span> : null}</>;
        const v = draft[k] ?? s.default ?? "";
        const set = (x: any) => setDraft({ ...draft, [k]: x });
        if (s.enum) return (
          <label key={k} className="lbl">{label}
            <select className="field" name={k} value={v} onChange={(e) => set(e.target.value)}>
              {s.enum.map((o: string) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
        );
        if (s.type === "array") return (
          <label key={k} className="lbl">{label}
            <input className="field" name={k} value={Array.isArray(v) ? v.join(", ") : v} placeholder="쉼표로 나눠 적기"
              onChange={(e) => set(e.target.value.split(",").map((x) => x.trim()).filter(Boolean))} />
          </label>
        );
        if (s.type === "boolean") return (
          <label key={k} className="row small"><input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} />{label}</label>
        );
        if (s.type === "integer" || s.type === "number") return (
          <label key={k} className="lbl">{label}
            <input className="field" name={k} type="number" min={s.minimum} max={s.maximum} value={v}
              onChange={(e) => set(e.target.value === "" ? undefined : Number(e.target.value))} />
          </label>
        );
        return (
          <label key={k} className="lbl">{label}
            <input className="field" name={k} type={s.format === "date" ? "date" : "text"} maxLength={s.maxLength} value={v}
              onChange={(e) => set(e.target.value)} />
          </label>
        );
      })}
      <button className="btn primary" disabled={(!dirty && !fresh) || saving}>{saving ? "저장 중…" : submitLabel || "저장"}</button>
    </form>
  );
}
