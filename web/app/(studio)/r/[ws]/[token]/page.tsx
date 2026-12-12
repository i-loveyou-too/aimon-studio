"use client";
// Shared report link for parents: no login, only this one report.
import { use, useEffect, useState } from "react";
import ReportView from "@/components/ReportView";
import { get } from "@/lib/studio-api";

export default function SharedReport({ params }: { params: Promise<{ ws: string; token: string }> }) {
  const { ws, token } = use(params);
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState("");
  useEffect(() => { get<any>(`/public/${ws}/report/${token}`).then(setD).catch((e) => setErr(e.message)); }, [ws, token]);
  return (
    <div className="wrap" style={{ maxWidth: 760 }}>
      {err && <p className="err">{err}</p>}
      {d && <ReportView r={d.report} student={d.student.name} channel={d.workspace.name} />}
      <p className="muted small noprint" style={{ marginTop: 16 }}>AIMON STUDIO</p>
    </div>
  );
}
