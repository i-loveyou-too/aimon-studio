"use client";
import Link from "next/link";
import { useState } from "react";
import TopBar from "@/components/TopBar";
import { post } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";

const ROLE: Record<string, string> = { owner: "소유자", teacher: "강사", assistant: "조교", student: "학생", parent: "학부모" };

export default function Home() {
  const { me, reload } = useMe();
  const [f, setF] = useState({ slug: "", name: "" });
  const [err, setErr] = useState("");
  if (!me) return null;
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    try { await post("/workspaces", f); setF({ slug: "", name: "" }); reload(); } catch (x: any) { setErr(x.message); }
  };
  return (
    <>
      <TopBar name={me.name} />
      <div className="wrap stack">
        <h1>내 공간</h1>
        <div className="sheet">
          {me.workspaces.map((w) => (
            <Link key={w.id} href={`/w/${w.slug}`} className="spread" style={{ padding: "10px 0", borderBottom: "1px dotted var(--line)", textDecoration: "none" }}>
              <span><b>{w.name}</b> <span className="muted small">/{w.slug}</span></span>
              <span className="tag">{w.kind === "personal" ? "개인" : "채널"} · {ROLE[w.role]}</span>
            </Link>
          ))}
        </div>
        <h2>새 채널 만들기</h2>
        <form className="row sheet" onSubmit={create}>
          <input className="field" placeholder="채널 이름 (예: 상승수학)" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          <input className="field" placeholder="주소 (영문, 예: sangseung)" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} required />
          <button className="btn primary" style={{ whiteSpace: "nowrap" }}>만들기</button>
        </form>
        {err && <p className="err">{err}</p>}
      </div>
    </>
  );
}
