"use client";
import { BlockView } from "./blocks";
import type { Page, Spec } from "@/lib/studio-types";

export default function SiteView({ spec, page, ws, role }: { spec: Spec; page: Page; ws: string | null; role?: string }) {
  const cls = ["site", spec.theme.paper === "grid" ? "paper-grid" : "", spec.theme.paper === "lined" ? "lined-paper" : "", `font-${spec.theme.font}`].join(" ");
  return (
    <div className={cls} style={{ ["--pen" as any]: spec.theme.accent, minHeight: "auto", padding: 20 }}>
      <h1 style={{ marginBottom: 4 }}>{spec.meta.title}</h1>
      {spec.meta.description ? <p className="muted" style={{ marginBottom: 16 }}>{spec.meta.description}</p> : <div style={{ height: 12 }} />}
      <h2 style={{ marginBottom: 12 }}><span className="hl">{page.title}</span></h2>
      {page.sections.map((s) => (
        <div key={s.id} className={`view-section ${s.layout}`}>
          {s.blocks.map((b) => <BlockView key={b.id} block={b} ctx={{ ws, role }} />)}
        </div>
      ))}
    </div>
  );
}
