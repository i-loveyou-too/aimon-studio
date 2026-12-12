"use client";
// Public channel page: one app serves every channel by reading its published spec.
import { use, useEffect, useState } from "react";
import SiteView from "@/components/SiteView";
import { get } from "@/lib/studio-api";
import type { Spec } from "@/lib/studio-types";

export default function PublicPage({ params }: { params: Promise<{ ws: string; project: string }> }) {
  const { ws, project } = use(params);
  const [d, setD] = useState<{ spec: Spec; workspace: { name: string } } | null>(null);
  const [err, setErr] = useState("");
  const [page, setPage] = useState(0);
  useEffect(() => { get<any>(`/public/${ws}/${project}`).then(setD).catch((e) => setErr(e.message)); }, [ws, project]);
  if (err) return <div className="wrap"><p className="err">{err}</p></div>;
  if (!d) return null;
  return (
    <div className="wrap" style={{ maxWidth: 1000 }}>
      <p className="muted small">{d.workspace.name}</p>
      {d.spec.pages.length > 1 && <div className="pagetabs">{d.spec.pages.map((p, i) => <button key={p.id} className={i === page ? "on" : ""} onClick={() => setPage(i)}>{p.title}</button>)}</div>}
      {d.spec.pages.length ? <SiteView spec={d.spec} page={d.spec.pages[page]} ws={null} /> : <p className="muted">공개된 화면이 없어요.</p>}
    </div>
  );
}
