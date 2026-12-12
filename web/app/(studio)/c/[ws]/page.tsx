"use client";
// A channel's front door: every published system with public pages.
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { get } from "@/lib/studio-api";

export default function ChannelHome({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = use(params);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState("");
  useEffect(() => { get<any>(`/public/${ws}`).then(setD).catch((e) => setErr(e.message)); }, [ws]);
  return (
    <div className="wrap" style={{ maxWidth: 760 }}>
      {err && <p className="err">{err}</p>}
      {d && <>
        <h1 className="underline-pen" style={{ display: "inline-block" }}>{d.workspace.name}</h1>
        <div className="stack" style={{ marginTop: 18 }} data-testid="channel-home">
          {d.projects.map((p: any) => (
            <Link key={p.slug} href={`/c/${ws}/${p.slug}`} className="sheet" style={{ display: "block", textDecoration: "none" }}>
              <b>{p.name}</b> <span className="muted small">{p.description}</span>
              <p className="small">{p.pages.join(" · ")}</p>
            </Link>
          ))}
          {!d.projects.length && <p className="muted">아직 공개된 페이지가 없어요.</p>}
        </div>
      </>}
      <p className="muted small" style={{ marginTop: 24 }}>AIMON STUDIO</p>
    </div>
  );
}
