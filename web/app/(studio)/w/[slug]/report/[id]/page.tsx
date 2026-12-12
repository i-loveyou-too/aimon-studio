"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import ReportView from "@/components/ReportView";
import TopBar from "@/components/TopBar";
import { tool } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";

export default function ReportPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  const { me } = useMe();
  const [r, setR] = useState<any>(null);
  const [role, setRole] = useState("");
  const [name, setName] = useState("");
  const [comment, setComment] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    const w = (await tool(slug, "core.workspace_get")).output;
    setRole(w.role);
    const o = (await tool(slug, "report.report_get", { id })).output;
    setR(o);
    setComment(o.comment || "");
    if (["owner", "teacher", "assistant"].includes(w.role)) {
      const st = (await tool(slug, "students.student_get", { id: o.student_id })).output;
      setName(st.name);
    } else {
      const mine = (await tool(slug, "students.me")).output.students;
      setName(mine.find((s: any) => s.id === o.student_id)?.name || "");
    }
  }, [slug, id]);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);

  const run = async (name: string, input: object, approved = false) => {
    setErr(""); setMsg("");
    try { const o = await tool(slug, name, input, { approved }); setMsg(o.summary); await load(); } catch (e: any) { setErr(e.message); }
  };

  if (!me || !r) return <>{err && <p className="err wrap">{err}</p>}</>;
  const staff = ["owner", "teacher", "assistant"].includes(role);
  const link = r.share_token ? `${location.origin}/r/${slug}/${r.share_token}` : "";
  return (
    <>
      <TopBar name={me.name}><Link className="muted" href={staff ? `/w/${slug}/edu` : `/w/${slug}`}>/ {slug}</Link><span className="muted">/ 리포트</span></TopBar>
      <div className="wrap stack" style={{ maxWidth: 820 }}>
        {err && <p className="err">{err}</p>}
        {msg && <p className="pen" data-testid="msg">{msg}</p>}
        {staff && (
          <div className="sheet stack noprint">
            <label className="lbl">총평 (학부모에게 보여요)
              <textarea className="field" rows={4} value={comment} onChange={(e) => setComment(e.target.value)} data-testid="comment" /></label>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <button className="btn" onClick={() => run("report.comment", { id, comment })}>총평 저장</button>
              {!r.published_at && !confirming && <button className="btn primary" onClick={() => setConfirming(true)}>학부모 링크 만들기</button>}
              {confirming && !r.published_at && <span className="row"><span className="pen small">링크를 받은 사람은 이 리포트를 볼 수 있어요. 공유할까요?</span>
                <button className="btn primary small" onClick={() => { setConfirming(false); run("report.publish", { id }, true); }}>공유</button>
                <button className="btn ghost small" onClick={() => setConfirming(false)}>취소</button></span>}
              {r.published_at && <>
                <input className="field" readOnly value={link} style={{ maxWidth: 420 }} data-testid="share-link" onFocus={(e) => e.target.select()} />
                <button className="btn small" onClick={() => navigator.clipboard?.writeText(link)}>복사</button>
                <button className="btn ghost small" onClick={() => run("report.unpublish", { id })}>공유 끄기</button>
              </>}
              <button className="btn ghost small" onClick={() => print()}>인쇄</button>
            </div>
          </div>
        )}
        <ReportView r={{ ...r, comment: staff ? comment : r.comment }} student={name} />
      </div>
    </>
  );
}
