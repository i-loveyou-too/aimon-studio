"use client";
// CLASS: teachers make a lesson (date, students, PDF/photo materials) and open the board; students get 수업 자료실,
// their published lessons grouped by date. Parents never see this (the tools refuse them).
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import TopBar from "@/components/TopBar";
import Toast, { type ToastMsg } from "@/components/Toast";
import { fileUrl, tool, undo, upload } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";

const todayKST = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const dayLabel = (d: string) => { const x = new Date(`${d}T00:00:00`); return `${x.getMonth() + 1}월 ${x.getDate()}일 (${DOW[x.getDay()]})`; };

export default function ClassPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const { me } = useMe();
  const [role, setRole] = useState("");
  const [on, setOn] = useState<boolean | null>(null);
  const [lessons, setLessons] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [month, setMonth] = useState("");
  const [toast, setToast] = useState<ToastMsg>(null);
  const [err, setErr] = useState("");
  const staff = ["owner", "teacher", "assistant"].includes(role);

  const load = useCallback(async () => {
    const w = (await tool(slug, "core.workspace_get")).output;
    setRole(w.role);
    const cat = (await tool(slug, "core.module_catalog")).output.modules;
    const has = !!cat.find((m: any) => m.id === "class")?.installed;
    setOn(has);
    if (!has) return;
    setLessons((await tool(slug, "class.lesson_list", { month })).output.items);
    if (["owner", "teacher", "assistant"].includes(w.role)) setStudents((await tool(slug, "students.roster", { show: "active" })).output.items);
  }, [slug, month]);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);

  const act = async (name: string, input: object) => {
    setErr("");
    try {
      const o = await tool(slug, name, input);
      setToast({ text: o.summary || "완료했어요.", undo: o.undoable && o.run_id ? async () => { await undo(slug, o.run_id!); load(); } : undefined });
      await load();
      return o;
    } catch (e: any) { setErr(e.message); }
  };

  const byDate: [string, any[]][] = [];
  for (const l of lessons) {
    const last = byDate.at(-1);
    if (last && last[0] === l.date) last[1].push(l); else byDate.push([l.date, [l]]);
  }

  if (!me) return null;
  return (
    <>
      <TopBar name={me.name}><Link className="muted" href={`/w/${slug}`}>/ {slug}</Link><span className="muted">/ {staff ? "수업" : "수업 자료실"}</span></TopBar>
      <div className="wrap stack">
        <h1>{staff ? "수업" : "수업 자료실"} <span className="muted" style={{ fontWeight: 400 }}>{staff ? "자료 위에 판서하고, 끝나면 학생에게 공개해요" : "선생님이 공개한 수업 자료와 판서"}</span></h1>
        {err && <p className="err">{err}</p>}
        {on === false && (staff
          ? <p className="sheet">수업(CLASS) 모듈이 꺼져 있어요. <button className="btn small primary" onClick={async () => { await act("core.module_install", { module_id: "class" }); }}>켜기</button></p>
          : <p className="muted">아직 수업 자료실이 열리지 않았어요.</p>)}

        {on && staff && <NewLesson slug={slug} students={students} setErr={setErr} onMade={async (input) => {
          const o = await act("class.lesson_create", input);
          if (o) location.href = `/w/${slug}/class/${o.output.id}`;
        }} />}

        {on && (
          <div className="row">
            <input className="field" type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 170 }} />
            {month && <button className="btn ghost small" onClick={() => setMonth("")}>전체</button>}
            <span className="muted">{lessons.length}개 수업</span>
          </div>
        )}
        {on && byDate.map(([d, ls]) => (
          <div key={d} className="stack" style={{ gap: 6 }}>
            <h3 className="hl" style={{ alignSelf: "flex-start" }}>{dayLabel(d)}</h3>
            {ls.map((l) => (
              <div key={l.id} className="sheet spread" data-testid="lesson">
                <span>
                  <Link href={`/w/${slug}/class/${l.id}`}><b>{l.title}</b></Link>{" "}
                  <span className="muted small">자료 {l.files.length} · 판서 {l.strokes}획</span>
                  {staff && (l.published_at ? <span className="pen small"> ✓ 학생 공개</span> : <span className="muted small"> · 비공개</span>)}
                  {l.summary && <div className="small muted">{l.summary}</div>}
                </span>
                <span className="row">
                  {l.board_file_id && <a className="btn small" href={fileUrl(slug, l.board_file_id)} target="_blank" rel="noreferrer">판서본 PDF</a>}
                  <Link className="btn small primary" href={`/w/${slug}/class/${l.id}`}>{staff ? "판서하기" : "보기"}</Link>
                </span>
              </div>
            ))}
          </div>
        ))}
        {on && !lessons.length && <p className="muted">{staff ? "아직 수업이 없어요. 위에서 자료를 올려 새 수업을 만드세요." : "아직 공개된 수업이 없어요."}</p>}
      </div>
      <Toast msg={toast} clear={() => setToast(null)} />
    </>
  );
}

function NewLesson({ slug, students, setErr, onMade }: { slug: string; students: any[]; setErr: (s: string) => void; onMade: (input: object) => Promise<void> }) {
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  return (
    <form className="sheet stack" style={{ gap: 8 }} onSubmit={async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const f = new FormData(form);
      const files = (form.elements.namedItem("files") as HTMLInputElement).files;
      try {
        const file_ids: string[] = [];
        for (const file of Array.from(files || [])) { setBusy(`${file.name} 올리는 중…`); file_ids.push((await upload(slug, file)).id); }
        setBusy("수업 만드는 중…");
        await onMade({ title: f.get("title"), date: f.get("date"), student_ids: ids, file_ids });
      } catch (er: any) { setErr(er.message); }
      setBusy("");
    }}>
      <b>새 수업</b>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <input className="field" name="title" placeholder="수업 제목 (예: 수열 2강)" required style={{ maxWidth: 240 }} />
        <input className="field" name="date" type="date" defaultValue={todayKST()} style={{ width: 150 }} />
        <input type="file" name="files" accept="application/pdf,image/*" multiple />
      </div>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <span className="muted small">학생</span>
        {students.map((s) => (
          <label key={s.id} className="row small" style={{ gap: 4 }}>
            <input type="checkbox" checked={ids.includes(s.id)} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />{s.name}
          </label>
        ))}
        {students.length > 1 && <button type="button" className="btn ghost small" onClick={() => setIds(ids.length === students.length ? [] : students.map((s) => s.id))}>모두</button>}
      </div>
      <div className="row"><button className="btn primary" disabled={!!busy}>만들고 판서 시작</button>{busy && <span className="muted">{busy}</span>}</div>
    </form>
  );
}
