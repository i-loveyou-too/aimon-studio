"use client";
import Link from "next/link";
import { post } from "@/lib/studio-api";

export default function TopBar({ children, name }: { children?: React.ReactNode; name?: string }) {
  return (
    <div className="topbar">
      <div className="in">
        <Link href="/" className="brand">AIMON <b>STUDIO</b></Link>
        <div className="row" style={{ flex: 1 }}>{children}</div>
        {name ? <span className="muted small">{name}</span> : null}
        <button className="btn ghost small" onClick={async () => { await post("/auth/logout").catch(() => {}); location.href = "/login"; }}>로그아웃</button>
      </div>
    </div>
  );
}
