"use client";
// What a member actually uses: staff see the working copy, students/parents the published pages for their role.
import Link from "next/link";
import { use, useEffect, useState } from "react";
import SiteView from "@/components/SiteView";
import TopBar from "@/components/TopBar";
import { tool } from "@/lib/studio-api";
import type { Spec } from "@/lib/studio-types";
import { useMe } from "@/lib/useMe";

export default function View({ params }: { params: Promise<{ slug: string; pid: string }> }) {
  const { slug, pid } = use(params);
  const { me } = useMe();
  const [d, setD] = useState<{ spec: Spec; role: string; rev: number } | null>(null);
  const [page, setPage] = useState(0);
  const [err, setErr] = useState("");
  useEffect(() => { tool(slug, "core.spec_view", { project_id: pid }).then((o) => setD(o.output)).catch((e) => setErr(e.message)); }, [slug, pid]);
  if (!me) return null;
  return (
    <>
      <TopBar name={me.name}>
        <Link href={`/w/${slug}`} className="muted">/ {slug}</Link>
        {d?.spec.pages.map((p, i) => (
          <button key={p.id} className={`btn small ${i === page ? "primary" : "ghost"}`} onClick={() => setPage(i)}>{p.title}</button>
        ))}
      </TopBar>
      <div className="wrap" style={{ maxWidth: 1100 }}>
        {err && <p className="err">{err}</p>}
        {d && (d.spec.pages.length ? <SiteView spec={d.spec} page={d.spec.pages[page]} ws={slug} role={d.role} /> : <p className="muted">볼 수 있는 화면이 아직 없어요.</p>)}
      </div>
    </>
  );
}
