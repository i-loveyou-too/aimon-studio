"use client";
// One worksheet: the student solves on the original question images; after grading, red-pen ○/✗ appear on each number.
// Staff open the same page to mark essays / unverified answers by hand (grade.mark).
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import TopBar from "@/components/TopBar";
import { fileUrl, tool } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩";

export default function SolvePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  const { me } = useMe();
  const [d, setD] = useState<any>(null);
  const [role, setRole] = useState("");
  const [ans, setAns] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    const w = (await tool(slug, "core.workspace_get")).output;
    setRole(w.role);
    const o = (await tool(slug, "solve.get", { id })).output;
    setD(o);
    setAns(o.assignment.answers || {});
  }, [slug, id]);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);

  if (!me || !d) return <>{err && <p className="err wrap">{err}</p>}</>;
  const a = d.assignment;
  const staff = ["owner", "teacher", "assistant"].includes(role);
  const student = role === "student";
  const open = student && a.status === "assigned";
  const marks: Record<string, any> = Object.fromEntries((a.result?.marks || []).map((m: any) => [m.item_id, m]));
  const res = a.result;

  const save = async (final: boolean) => {
    setErr(""); setMsg("");
    if (final) {
      const blank = d.items.filter((i: any) => !ans[i.id]).length;
      if (blank && !confirm(`${blank}문항이 비어 있어요. 그래도 제출할까요?`)) return;
    }
    try { const o = await tool(slug, "solve.submit", { id, answers: ans, final }); setMsg(o.summary); await load(); }
    catch (e: any) { setErr(e.message); }
  };
  const mark = async (item_id: string, correct: boolean) => {
    try { const o = await tool(slug, "grade.mark", { id, item_id, correct }); setMsg(o.summary); await load(); }
    catch (e: any) { setErr(e.message); }
  };

  return (
    <>
      <TopBar name={me.name}><Link className="muted" href={staff ? `/w/${slug}/edu` : `/w/${slug}`}>/ {slug}</Link><span className="muted">/ {a.title}</span></TopBar>
      <div className="wrap stack" style={{ maxWidth: 820 }}>
        <div className="spread">
          <div>
            <h1>{a.title}</h1>
            <p className="muted">{a.due ? `${a.due}까지 · ` : ""}{a.status === "graded" ? "채점 끝" : a.status === "submitted" ? "제출함 · 선생님 채점 중" : "푸는 중"}
              {d.paper_file_id && <> · <a href={fileUrl(slug, d.paper_file_id)} target="_blank">PDF로 받기</a></>}</p>
          </div>
          {res && (res.graded_count > 0) && (
            <div style={{ textAlign: "right" }} data-testid="score">
              <span className="scorebig">{res.score != null ? `${res.score}점` : `${res.correct_count}/${res.graded_count}`}</span>
              <p className="muted small">{res.correct_count}/{res.graded_count} 맞음{res.pending.length ? ` · 채점 대기 ${res.pending.length}` : ""}</p>
            </div>
          )}
        </div>
        {a.feedback && <p className="sheet"><span className="pen">선생님:</span> {a.feedback}</p>}
        {err && <p className="err">{err}</p>}
        {msg && <p className="pen" data-testid="msg">{msg}</p>}

        <div className="sheet" style={{ paddingLeft: 24 }}>
          {d.items.map((it: any) => {
            const m = marks[it.id];
            const mine = ans[it.id] || "";
            return (
              <div key={it.id} className="q" data-testid="q">
                {m?.correct === true && <span className="mark o" aria-label="맞음" />}
                {m?.correct === false && <span className="mark" aria-label="틀림">✗</span>}
                <span className="no">{it.no}.</span>
                <div className="spread small muted"><span>{it.unit}</span><span>{it.points ? `[${it.points}점]` : ""}</span></div>
                {it.file_id ? <img className="qimg" src={fileUrl(slug, it.file_id)} alt={`${it.no}번 문항`} /> : <p style={{ whiteSpace: "pre-wrap" }}>{it.text}</p>}
                <div className="row" style={{ marginTop: 8, flexWrap: "wrap" }}>
                  {it.form === "choice" ? (
                    Array.from({ length: it.choices || 5 }, (_, i) => String(i + 1)).map((c) => (
                      <button key={c} type="button" disabled={!open}
                        className={`choice${mine === c || mine === CIRCLED[Number(c) - 1] ? " on" : ""}${it.answer && String(it.answer).replace(/[①-⑩]/, (x) => String(CIRCLED.indexOf(x) + 1)) === c ? " ans" : ""}`}
                        onClick={() => setAns({ ...ans, [it.id]: mine === c ? "" : c })}>{CIRCLED[Number(c) - 1]}</button>
                    ))
                  ) : it.form === "short" ? (
                    <input className="field" style={{ width: 160 }} disabled={!open} value={mine} placeholder="답" onChange={(e) => setAns({ ...ans, [it.id]: e.target.value })} />
                  ) : (
                    <input className="field" disabled={!open} value={mine} placeholder="서술형: 풀이는 종이에, 한 줄 요약" onChange={(e) => setAns({ ...ans, [it.id]: e.target.value })} />
                  )}
                  {it.answer != null && it.answer !== "" && !open && <span className="muted small">정답 <span className="hl">{it.answer}</span></span>}
                  {it.solution_file_id && <a className="small" href={fileUrl(slug, it.solution_file_id)} target="_blank">해설</a>}
                  {staff && a.submitted_at && (
                    <span className="row" style={{ marginLeft: "auto" }}>
                      {m && m.correct == null && <span className="pen small">채점 대기</span>}
                      <button className="btn small pen" onClick={() => mark(it.id, true)}>○</button>
                      <button className="btn small pen" onClick={() => mark(it.id, false)}>✗</button>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {open && (
          <div className="row noprint" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={() => save(false)}>임시 저장</button>
            <button className="btn primary" onClick={() => save(true)}>제출하고 채점받기</button>
          </div>
        )}
      </div>
    </>
  );
}
