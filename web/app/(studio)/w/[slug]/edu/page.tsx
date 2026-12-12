"use client";
// Teacher's education desk: bank → worksheet PDF → assign → grade → FIX → report. Every button is a real tool call.
import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import TopBar from "@/components/TopBar";
import Toast, { type ToastMsg } from "@/components/Toast";
import { batch, fileUrl, tool, undo, upload, type ToolOut } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";

type Tab = "bank" | "paper" | "grade" | "fix" | "report";
const TABS: [Tab, string][] = [["bank", "문제은행"], ["paper", "학습지"], ["grade", "채점"], ["fix", "오답 복습"], ["report", "리포트"]];
const FORM: Record<string, string> = { choice: "객관식", short: "단답형", essay: "서술형" };
const todayKST = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(new Date(d).getTime() + n * 864e5).toISOString().slice(0, 10);

export default function EduPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const { me } = useMe();
  const [tab, setTab] = useState<Tab>("bank");
  const [mods, setMods] = useState<Record<string, boolean>>({});
  const [items, setItems] = useState<any[]>([]);
  const [papers, setPapers] = useState<any[]>([]);
  const [asg, setAsg] = useState<any[]>([]);
  const [due, setDue] = useState<any[]>([]);
  const [reports, setReports] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [toast, setToast] = useState<ToastMsg>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const cat = (await tool(slug, "core.module_catalog")).output.modules;
    const on: Record<string, boolean> = Object.fromEntries(cat.map((m: any) => [m.id, m.installed]));
    setMods(on);
    if (on.students) setStudents((await tool(slug, "students.roster", { show: "active" })).output.items);
    if (on.bank) setItems((await tool(slug, "bank.item_list", { limit: 1000 })).output.items);
    if (on.paper) setPapers((await tool(slug, "paper.paper_list", { limit: 1000 })).output.items);
    if (on.solve) setAsg((await tool(slug, "solve.list", {})).output.items);
    if (on.fix) setDue((await tool(slug, "fix.due", { until: addDays(todayKST(), 365) })).output.items);
    if (on.report) setReports((await tool(slug, "report.report_list", { limit: 1000 })).output.items);
  }, [slug]);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);

  const act = async (name: string, input: object, opts: { approved?: boolean } = {}): Promise<ToolOut | undefined> => {
    setErr("");
    try {
      const o = await tool(slug, name, input, opts);
      setToast({ text: o.summary || "완료했어요.", undo: o.undoable && o.run_id ? async () => { await undo(slug, o.run_id!); load(); } : undefined });
      await load();
      return o;
    } catch (e: any) { setErr(e.message); }
  };

  const sname = useMemo(() => Object.fromEntries(students.map((s) => [s.id, s.name])), [students]);
  const shown = items.filter((i) => !q || [i.source, i.unit, i.area, i.text, ...(i.tags || [])].join(" ").includes(q));
  const missing = ["bank", "paper", "grade", "solve", "fix", "report"].filter((m) => mods[m] === false);

  if (!me) return null;
  return (
    <>
      <TopBar name={me.name}><Link className="muted" href={`/w/${slug}`}>/ {slug}</Link><span className="muted">/ 교육</span></TopBar>
      <div className="wrap stack">
        <h1>교육 <span className="muted" style={{ fontWeight: 400 }}>문제은행 → 학습지 → 풀이·채점 → 복습 → 리포트</span></h1>
        {missing.length > 0 && (
          <div className="sheet row" style={{ flexWrap: "wrap" }}>
            <span className="muted">꺼진 모듈:</span>
            {missing.map((m) => <span key={m} className="tag">{m}</span>)}
            <button className="btn small primary" disabled={busy} onClick={async () => {
              setBusy(true);
              for (const m of ["students", "bank", "paper", "grade", "solve", "fix", "report"]) if (mods[m] === false) await act("core.module_install", { module_id: m });
              setBusy(false);
            }}>모두 켜기</button>
          </div>
        )}
        {err && <p className="err">{err}</p>}
        <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>

        {tab === "bank" && mods.bank && (
          <div className="stack">
            <BankUpload slug={slug} onDone={load} setErr={setErr} setToast={setToast} />
            <div className="row">
              <input className="field" placeholder="찾기: 출처·단원·태그" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 280 }} />
              <span className="muted">{shown.length}문항 · 고른 문항 {picked.length}</span>
              {picked.length > 0 && <button className="btn small" onClick={() => setTab("paper")}>고른 {picked.length}문항으로 학습지 →</button>}
            </div>
            <table className="tbl" data-testid="bank-table">
              <thead><tr><th></th><th>문항</th><th>출처</th><th>단원</th><th>유형</th><th>정답</th><th>배점</th><th>난이도</th><th>태그</th><th>해설</th><th></th></tr></thead>
              <tbody>
                {shown.map((i) => (
                  <tr key={i.id}>
                    <td><input type="checkbox" checked={picked.includes(i.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, i.id] : picked.filter((x) => x !== i.id))} /></td>
                    <td style={{ width: 200 }}>{i.file_id ? <img className="qimg" src={fileUrl(slug, i.file_id)} alt="" style={{ maxHeight: 70 }} /> : <span className="muted small">{(i.text || "").slice(0, 40)}</span>}</td>
                    <td>{i.source} {i.no ? `${i.no}번` : ""}{i.rights === "internal" && <span className="tag" title="평가원·교육청 원본: 채널 안에서만">내부용</span>}</td>
                    <td><InlineEdit value={i.unit} onSave={(v) => act("bank.item_update", { id: i.id, changes: { unit: v } })} /></td>
                    <td>
                      <select className="field" value={i.form} onChange={(e) => act("bank.item_update", { id: i.id, changes: { form: e.target.value } })} style={{ width: 90 }}>
                        {Object.entries(FORM).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                      </select>
                    </td>
                    <td><InlineEdit value={i.answer} placeholder="정답" pen={!i.answer && i.form !== "essay"}
                      onSave={(v) => act("bank.item_update", { id: i.id, changes: { answer: v, answer_status: "verified" } })} /></td>
                    <td><InlineEdit value={String(i.points || "")} width={50} onSave={(v) => act("bank.item_update", { id: i.id, changes: { points: Number(v) || 0 } })} /></td>
                    <td>
                      <select className="field" name="difficulty" value={i.difficulty || 3} title="난이도 1~5" style={{ width: 70 }}
                        onChange={(e) => act("bank.item_update", { id: i.id, changes: { difficulty: Number(e.target.value) } })}>
                        {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{"★".repeat(n)}</option>)}
                      </select>
                    </td>
                    <td><InlineEdit value={(i.tags || []).join(", ")} placeholder="쉼표로" width={110}
                      onSave={(v) => act("bank.item_update", { id: i.id, changes: { tags: v.split(",").map((x) => x.trim()).filter(Boolean) } })} /></td>
                    <td><SolutionCell slug={slug} item={i} setErr={setErr} onSave={(fid) => act("bank.item_update", { id: i.id, changes: { solution_file_id: fid } })} /></td>
                    <td><button className="btn ghost small" onClick={() => act("bank.item_delete", { id: i.id })}>지우기</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!items.length && <p className="muted">문항 이미지나 PDF를 올리면 한 장에 한 문항씩 들어가요.</p>}
          </div>
        )}

        {tab === "paper" && mods.paper && (
          <div className="stack">
            <form className="sheet row" style={{ flexWrap: "wrap" }} onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const o = await act("paper.paper_create", { title: f.get("title"), item_ids: picked, layout: f.get("layout") });
              if (o) { await act("paper.render", { id: o.output.id }); setPicked([]); }
            }}>
              <b>새 학습지</b>
              <span className="muted">고른 문항 {picked.length}개{picked.length === 0 && " (문제은행에서 고르세요)"}</span>
              <input className="field" name="title" placeholder="제목 (예: 수열 클리닉 1회)" required style={{ maxWidth: 260 }} />
              <select className="field" name="layout" style={{ width: 90 }}><option value="two">2단</option><option value="one">1단</option></select>
              <button className="btn primary" disabled={!picked.length}>만들고 PDF로</button>
            </form>
            <table className="tbl" data-testid="paper-table">
              <thead><tr><th>학습지</th><th>문항</th><th>PDF</th><th>내주기</th></tr></thead>
              <tbody>
                {papers.map((p) => (
                  <tr key={p.id}>
                    <td><b>{p.title}</b></td>
                    <td>{p.item_ids.length}</td>
                    <td>{p.file_id ? <a href={fileUrl(slug, p.file_id)} target="_blank">PDF 열기</a> : <button className="btn small" onClick={() => act("paper.render", { id: p.id })}>PDF 만들기</button>}</td>
                    <td><AssignForm students={students} onAssign={(ids, d) => act("solve.assign", { paper_id: p.id, student_ids: ids, due: d || null })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === "grade" && mods.solve && (
          <table className="tbl" data-testid="grade-table">
            <thead><tr><th>학생</th><th>학습지</th><th>상태</th><th>점수</th><th></th></tr></thead>
            <tbody>
              {asg.map((a) => (
                <tr key={a.id}>
                  <td>{sname[a.student_id] || "-"}</td>
                  <td>{a.title}</td>
                  <td>{a.status === "graded" ? <span className="check">✓ 채점 끝</span> : a.status === "submitted" ? <span className="pen">직접 채점할 문항 있음</span> : <span className="muted">{a.due ? `~${a.due}` : "미제출"}</span>}</td>
                  <td>{a.score != null ? <span className="pen">{a.score}/{a.total}</span> : ""}{a.wrong_count ? <span className="muted"> · ✗{a.wrong_count}</span> : ""}</td>
                  <td className="row"><Link className="btn small" href={`/w/${slug}/solve/${a.id}`}>{a.status === "submitted" ? "채점하기" : "보기"}</Link>
                    {a.status === "assigned" && <button className="btn ghost small" onClick={() => act("solve.unassign", { ids: [a.id] })}>거두기</button>}</td>
                </tr>
              ))}
              {!asg.length && <tr><td colSpan={5} className="muted">내준 학습지가 없어요.</td></tr>}
            </tbody>
          </table>
        )}

        {tab === "fix" && mods.fix && (
          <div className="stack">
            <p className="muted">틀린 문항은 채점되면 1·3·7일 뒤 다시 풀도록 자동으로 예약돼요. 밀린 복습을 한 장의 PATCH 학습지로 묶어 내줄 수 있어요.</p>
            {Object.entries(due.reduce((m: Record<string, any[]>, r) => ((m[r.student_id] ||= []).push(r), m), {})).map(([sid, rs]) => (
              <div key={sid} className="sheet">
                <div className="spread">
                  <b>{sname[sid] || "학생"}</b>
                  <span className="row"><span className="muted">{rs.length}문항 · 가장 빠른 날 {rs[0].due}</span>
                    <button className="btn small primary" onClick={() => act("fix.make_paper", { student_id: sid, until: addDays(todayKST(), 365) })}>PATCH 학습지 만들어 내주기</button></span>
                </div>
                <ul className="plain">{rs.map((r) => <li key={r.id} className="spread"><span>{r.item?.source} {r.item?.no ? `${r.item.no}번` : ""} <span className="muted">{r.item?.unit}</span></span><span className="muted small">{r.due} · {r.step + 1}회차</span></li>)}</ul>
              </div>
            ))}
            {!due.length && <p><span className="check">✓</span> 밀린 복습이 없어요.</p>}
          </div>
        )}

        {tab === "report" && mods.report && (
          <div className="stack">
            <form className="sheet row" style={{ flexWrap: "wrap" }} onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const o = await act("report.build", { student_id: f.get("sid"), start: f.get("start"), end: f.get("end") });
              if (o) location.href = `/w/${slug}/report/${o.output.id}`;
            }}>
              <b>리포트 만들기</b>
              <select className="field" name="sid" required style={{ width: 120 }}>{students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              <input className="field" type="date" name="start" defaultValue={addDays(todayKST(), -6)} style={{ width: 150 }} />
              <span>~</span>
              <input className="field" type="date" name="end" defaultValue={todayKST()} style={{ width: 150 }} />
              <button className="btn primary">실제 기록으로 만들기</button>
            </form>
            <table className="tbl">
              <thead><tr><th>학생</th><th>기간</th><th>공유</th><th></th></tr></thead>
              <tbody>
                {[...reports].sort((a, b) => b.end.localeCompare(a.end)).map((r) => (
                  <tr key={r.id}><td>{sname[r.student_id] || "-"}</td><td>{r.start} ~ {r.end}</td>
                    <td>{r.published_at ? <span className="check">✓ 링크 공유 중</span> : <span className="muted">작성 중</span>}</td>
                    <td><Link className="btn small" href={`/w/${slug}/report/${r.id}`}>열기</Link></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <Toast msg={toast} clear={() => setToast(null)} />
    </>
  );
}

function InlineEdit({ value, onSave, placeholder, width = 90, pen }: { value: string; onSave: (v: string) => void; placeholder?: string; width?: number; pen?: boolean }) {
  const [v, setV] = useState(value || "");
  useEffect(() => setV(value || ""), [value]);
  return <input className="field" value={v} placeholder={placeholder} style={{ width, borderColor: pen ? "var(--pen)" : undefined }}
    onChange={(e) => setV(e.target.value)} onBlur={() => v !== (value || "") && onSave(v)}
    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}

function SolutionCell({ slug, item, setErr, onSave }: { slug: string; item: any; setErr: (s: string) => void; onSave: (fid: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <span className="row small" style={{ gap: 4, whiteSpace: "nowrap" }} data-testid="solution">
      {item.solution_file_id && <><a href={fileUrl(slug, item.solution_file_id)} target="_blank" rel="noreferrer">✓ 보기</a>
        <button className="btn ghost small" title="해설 떼기" onClick={() => onSave(null)}>×</button></>}
      <label className="btn ghost small" style={{ cursor: "pointer" }}>{busy ? "올리는 중…" : item.solution_file_id ? "바꾸기" : "올리기"}
        <input type="file" accept="image/*,application/pdf" hidden onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setBusy(true);
          try { onSave((await upload(slug, f)).id); } catch (er: any) { setErr(er.message); }
          setBusy(false);
          e.target.value = "";
        }} />
      </label>
    </span>
  );
}

function AssignForm({ students, onAssign }: { students: any[]; onAssign: (ids: string[], due: string) => void }) {
  const [ids, setIds] = useState<string[]>([]);
  const [d, setD] = useState("");
  return (
    <div className="row" style={{ flexWrap: "wrap" }}>
      {students.map((s) => (
        <label key={s.id} className="small row" style={{ gap: 3 }}>
          <input type="checkbox" checked={ids.includes(s.id)} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />{s.name}
        </label>
      ))}
      <input className="field" type="date" value={d} onChange={(e) => setD(e.target.value)} style={{ width: 140 }} />
      <button className="btn small primary" disabled={!ids.length} onClick={() => { onAssign(ids, d); setIds([]); }}>내주기</button>
    </div>
  );
}

function BankUpload({ slug, onDone, setErr, setToast }: { slug: string; onDone: () => void; setErr: (s: string) => void; setToast: (t: ToastMsg) => void }) {
  const [busy, setBusy] = useState("");
  return (
    <form className="sheet row" style={{ flexWrap: "wrap" }} onSubmit={async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const f = new FormData(form);
      const files = (form.elements.namedItem("files") as HTMLInputElement).files;
      if (!files?.length) return;
      const source = String(f.get("source") || "");
      const official = /평가원|교육청|학평|수능|모의/.test(source);
      let no = Number(f.get("no") || 1);
      const calls: { tool: string; input: object }[] = [];
      try {
        for (const file of Array.from(files)) {
          setBusy(`${file.name} 올리는 중…`);
          const up = await upload(slug, file);
          calls.push({ tool: "bank.item_create", input: { source, no: no++, unit: f.get("unit") || "", area: f.get("area") || "", form: f.get("form"),
            points: Number(f.get("points") || 0), file_id: up.id, rights: official ? "internal" : "own", answer_status: "verified" } });
        }
        const r = await batch(slug, calls);
        setToast({ text: `문항 ${r.results.length}개를 넣었어요. 정답 칸을 채워 주세요.` });
        form.reset();
        onDone();
      } catch (e: any) { setErr(e.message); }
      setBusy("");
    }}>
      <b>문항 올리기</b>
      <input type="file" name="files" accept="image/*,application/pdf" multiple required />
      <input className="field" name="source" placeholder="출처 (예: 2025 6월 평가원)" style={{ width: 190 }} />
      <input className="field" name="no" type="number" min={1} placeholder="시작 번호" style={{ width: 90 }} />
      <input className="field" name="unit" placeholder="단원" style={{ width: 100 }} />
      <select className="field" name="area" style={{ width: 90 }}><option value="공통">공통</option><option value="미적분">미적분</option><option value="확통">확통</option><option value="기하">기하</option><option value="">기타</option></select>
      <select className="field" name="form" style={{ width: 90 }}><option value="choice">객관식</option><option value="short">단답형</option><option value="essay">서술형</option></select>
      <input className="field" name="points" type="number" min={0} placeholder="배점" style={{ width: 70 }} />
      <button className="btn primary">넣기</button>
      {busy && <span className="muted">{busy}</span>}
      <p className="muted small" style={{ width: "100%" }}>원본 이미지·PDF 그대로 보관해요(LaTeX 변환 없음). 평가원·교육청 기출은 ‘내부용’으로 표시되어 이 채널 안에서만 써요.</p>
    </form>
  );
}
