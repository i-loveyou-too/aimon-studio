"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import AgentBox from "@/components/AgentBox";
import { BlockView } from "@/components/blocks";
import TemplatePicker from "@/components/TemplatePicker";
import TopBar from "@/components/TopBar";
import Toast, { type ToastMsg } from "@/components/Toast";
import { get, tool, undo, type ToolOut } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";
import type { Project } from "@/lib/studio-types";

const ROLE: Record<string, string> = { owner: "소유자", teacher: "강사", assistant: "조교", student: "학생", parent: "학부모" };

export default function WorkspacePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const { me } = useMe();
  const [ws, setWs] = useState<any>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [mods, setMods] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [students, setStudents] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [usage, setUsage] = useState<any>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    get<any>("/registry").then((r) => setTitles(Object.fromEntries(r.modules.flatMap((m: any) => m.tools.map((t: any) => [t.name, t.title]))))).catch(() => {});
  }, []);
  const [showTpl, setShowTpl] = useState(false);
  const [toast, setToast] = useState<ToastMsg>(null);
  const [err, setErr] = useState("");
  const staff = ws && ["owner", "teacher"].includes(ws.role);

  const load = useCallback(async () => {
    const w = (await tool(slug, "core.workspace_get")).output;
    setWs(w);
    setProjects((await tool(slug, "core.project_list")).output.projects);
    const cat = (await tool(slug, "core.module_catalog")).output.modules;
    setMods(cat);
    if (["owner", "teacher", "assistant"].includes(w.role)) {
      setMembers((await tool(slug, "core.member_list")).output.members);
      if (cat.find((m: any) => m.id === "students")?.installed) setStudents((await tool(slug, "students.roster", { show: "all" })).output.items);
      setRuns((await get<any>(`/w/${slug}/runs?limit=15`)).runs);
      if (["owner", "teacher"].includes(w.role)) setUsage((await tool(slug, "platform.usage")).output);
    }
  }, [slug]);
  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);

  const act = async (name: string, input: object) => {
    setErr("");
    try {
      const o: ToolOut = await tool(slug, name, input);
      setToast({ text: o.summary || "완료했어요.", undo: o.undoable && o.run_id ? async () => { await undo(slug, o.run_id!); load(); } : undefined });
      await load();
      return o;
    } catch (e: any) { setErr(e.message); }
  };

  if (!me || !ws) return <>{err && <p className="err wrap">{err}</p>}</>;
  return (
    <>
      <TopBar name={me.name}><span className="muted">/ {ws.name}</span></TopBar>
      <div className="wrap stack">
        <div className="spread"><h1>{ws.name}</h1><span className="tag">{ROLE[ws.role]}</span></div>
        {err && <p className="err">{err}</p>}
        {["owner", "teacher", "assistant", "student"].includes(ws.role) && <AgentBox ws={slug} onDone={load} hint={ws.role === "student" ? "예: 오늘 뭐 해야 해? / 기억해: 이번 주는 내신 대비" : undefined} />}

        {["owner", "teacher", "assistant", "student"].includes(ws.role) && (
          <div className="sheet spread"><span><b>AIMON 화면</b> <span className="muted">{ws.role === "student" ? "홈·과제·캘린더·성장 기록·모의고사" : "학생 관리·과제·수업 기록·리포트·모의고사·CLASS"} (기존 AIMON 그대로)</span></span>
            <a className="btn primary" href={`/aimon/${slug}`}>열기</a></div>
        )}
        {mods.some((m) => m.id === "coach" && m.installed) && (
          <div className={`view-section${staff ? " two" : ""}`}>
            <BlockView block={{ id: "today", type: "coach.today", props: {} } as any} ctx={{ ws: slug, role: ws.role }} onChanged={load} />
            {staff && <BlockView block={{ id: "sugg", type: "coach.suggestions", props: {} } as any} ctx={{ ws: slug, role: ws.role }} onChanged={load} />}
          </div>
        )}
        {staff && !mods.some((m) => m.id === "coach" && m.installed) && (
          <p className="muted">AI 코치·비서를 켜면 여기에 ‘오늘 챙길 것’과 제안 카드가 나와요. <button className="btn small" onClick={() => act("core.module_install", { module_id: "coach" })}>켜기</button></p>
        )}
        {staff && mods.some((m) => m.id === "bank" && m.installed) && (
          <div className="sheet spread"><span><b>교육</b> <span className="muted">문제은행 → 학습지 PDF → 풀이·자동 채점 → 오답 복습 → 리포트</span></span>
            <Link className="btn primary" href={`/w/${slug}/edu`}>열기</Link></div>
        )}
        {["owner", "teacher", "assistant"].includes(ws.role) && mods.some((m) => m.id === "class" && m.installed) && (
          <div className="sheet spread"><span><b>수업(CLASS)</b> <span className="muted">PDF·사진 자료 위에 판서 → 판서본 PDF → 학생 공개</span></span>
            <Link className="btn primary" href={`/w/${slug}/class`}>열기</Link></div>
        )}
        {staff && !mods.some((m) => m.id === "bank" && m.installed) && (
          <p className="muted">교육 기능(문제은행·학습지·채점·리포트)은 아래 모듈에서 켜거나 <Link href={`/w/${slug}/edu`}>교육 화면</Link>에서 한 번에 켤 수 있어요.</p>
        )}
        {!staff && ws.role !== "assistant" && (
          <div className="view-section two">
            {([["solve", "solve.todo"], ["fix", "fix.today"], ["report", "report.latest"], ["class", "class.recent"]] as const)
              .filter(([m]) => m !== "class" || ws.role === "student")
              .filter(([m]) => mods.some((x) => x.id === m && x.installed))
              .map(([, t]) => <BlockView key={t} block={{ id: t, type: t, props: {} } as any} ctx={{ ws: slug, role: ws.role }} onChanged={load} />)}
          </div>
        )}

        <h2>프로젝트</h2>
        <div className="sheet">
          {projects.map((p) => (
            <div key={p.id} className="spread" style={{ padding: "8px 0", borderBottom: "1px dotted var(--line)" }}>
              <span><b>{p.name}</b> <span className="muted small">rev {p.current_rev}{p.published_rev ? ` · 게시 rev ${p.published_rev}` : ""}{p.archived ? " · 보관됨" : ""}</span></span>
              <span className="row">
                {p.published_rev ? <Link className="btn ghost small" href={`/c/${slug}/${p.slug}`} target="_blank">공개 페이지</Link> : null}
                <Link className="btn ghost small" href={`/w/${slug}/p/${p.id}/view`}>보기</Link>
                {staff && <Link className="btn small" href={`/w/${slug}/p/${p.id}`}>편집</Link>}
              </span>
            </div>
          ))}
          {!projects.length && <p className="muted">아직 프로젝트가 없어요. 템플릿으로 시작하면 페이지·모듈·자동화가 한 번에 들어가요.</p>}
          {staff && (
            <div style={{ marginTop: 10 }}>
              <button className="btn small" onClick={() => setShowTpl(!showTpl)}>{showTpl ? "템플릿 닫기" : "템플릿으로 시작"}</button>
              {showTpl && <div style={{ marginTop: 10 }}><TemplatePicker ws={slug} onStarted={(o) => {
                setShowTpl(false);
                setToast({ text: o.summary, undo: o.run_id ? async () => { await undo(slug, o.run_id); load(); } : undefined });
                load();
              }} /></div>}
            </div>
          )}
          {staff && (
            <form className="row" style={{ marginTop: 12 }} onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget as HTMLFormElement);
              act("core.project_create", { name: f.get("name"), slug: f.get("pslug") });
              (e.currentTarget as HTMLFormElement).reset();
            }}>
              <input className="field" name="name" placeholder="프로젝트 이름 (예: 고2 관리반)" required />
              <input className="field" name="pslug" placeholder="주소 (예: g2)" required />
              <button className="btn primary" style={{ whiteSpace: "nowrap" }}>새 프로젝트</button>
            </form>
          )}
        </div>

        {staff && <>
          <h2>모듈</h2>
          <div className="sheet">
            {mods.map((m) => (
              <div key={m.id} className="spread" style={{ padding: "6px 0", borderBottom: "1px dotted var(--line)" }}>
                <span>{m.installed ? <span className="check">✓ </span> : <span className="muted">○ </span>}<b>{m.title}</b> <span className="muted small">{m.description}</span></span>
                {m.core ? <span className="tag">기본</span> : m.installed
                  ? <button className="btn small" onClick={() => act("core.module_uninstall", { module_id: m.id })}>끄기</button>
                  : <button className="btn small primary" onClick={() => act("core.module_install", { module_id: m.id })}>켜기</button>}
              </div>
            ))}
          </div>
        </>}

        {staff && mods.find((m) => m.id === "students")?.installed && <>
          <h2>학생</h2>
          <div className="sheet">
            {students.map((s) => (
              <div key={s.id} className="spread" style={{ padding: "6px 0", borderBottom: "1px dotted var(--line)" }}>
                <span>{s.status === "active" ? <span className="check">✓ </span> : <span className="x-mark">× </span>}{s.name} <span className="muted small">{s.grade} {s.school}</span></span>
                <select className="field" style={{ width: 100 }} value={s.status} onChange={(e) => act("students.set_status", { id: s.id, status: e.target.value })}>
                  <option value="active">재원</option><option value="paused">휴원</option><option value="left">퇴원</option>
                </select>
              </div>
            ))}
            <form className="row" style={{ marginTop: 10 }} onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget as HTMLFormElement);
              act("students.student_create", { name: f.get("name"), grade: f.get("grade") || "" });
              (e.currentTarget as HTMLFormElement).reset();
            }}>
              <input className="field" name="name" placeholder="학생 이름" required />
              <input className="field" name="grade" placeholder="학년 (예: 고2)" />
              <button className="btn" style={{ whiteSpace: "nowrap" }}>학생 추가</button>
            </form>
          </div>
        </>}

        {staff && <>
          <h2>구성원</h2>
          <div className="sheet">
            {members.map((m) => (
              <div key={m.account_id} className="spread" style={{ padding: "6px 0", borderBottom: "1px dotted var(--line)" }}>
                <span>{m.name} <span className="muted small">{m.email}</span></span><span className="tag">{ROLE[m.role]}</span>
              </div>
            ))}
            <form className="row" style={{ marginTop: 10 }} onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget as HTMLFormElement);
              act("core.member_add", { email: f.get("email"), role: f.get("role") });
            }}>
              <input className="field" name="email" type="email" placeholder="가입한 이메일" required />
              <select className="field" name="role" style={{ width: 110 }}><option value="student">학생</option><option value="parent">학부모</option><option value="assistant">조교</option><option value="teacher">강사</option></select>
              <button className="btn" style={{ whiteSpace: "nowrap" }}>초대</button>
            </form>
          </div>

          {usage && <>
            <h2>사용량 <span className="muted" style={{ fontWeight: 400 }}>{usage.plan_title} 플랜 · {usage.month.slice(0, 7)}</span></h2>
            <div className="sheet" data-testid="usage">
              {([["active_students", "활성 학생", "students", "명"], ["ai_runs", "AI 실행", "ai_runs", "회"], ["flow_runs", "자동화 실행", "flow_runs", "회"], ["storage_mb", "저장 공간", "storage_mb", "MB"]] as const).map(([k, label, lim, unit]) => {
                const v = usage.usage[k], max = usage.limits[lim];
                return (
                  <div key={k} className="meter"><span>{label}</span>
                    <div className={`bar${v > max ? " low" : ""}`}><i style={{ width: `${Math.min(100, (100 * v) / max)}%` }} /></div>
                    <span className={v > max ? "pen" : "muted"}>{v}/{max}{unit}</span></div>
                );
              })}
              <p className="muted small">활성 학생 = 이번 달 기록이 있는 재원생. 한도를 넘으면 지금은 알려 주기만 해요(결제는 나중에).</p>
            </div>
          </>}

          <h2>실행 기록</h2>
          <div className="sheet">
            {runs.map((r) => (
              <div key={r.id} className="spread hist-item">
                <span><span className={r.status === "failed" ? "x-mark" : r.status === "undone" ? "muted" : "check"}>{r.status === "failed" ? "×" : r.status === "undone" ? "↺" : "✓"}</span> {titles[r.tool] || r.tool} <span className="muted">{r.actor} · {({ ui: "화면", agent: "AI", flow: "자동화", api: "API", system: "시스템" } as Record<string, string>)[r.via] || r.via} · {new Date(r.at).toLocaleString("ko-KR")}</span></span>
                {r.undoable && <button className="btn ghost small" onClick={async () => { await undo(slug, r.id); load(); }}>되돌리기</button>}
              </div>
            ))}
          </div>
        </>}
      </div>
      <Toast msg={toast} clear={() => setToast(null)} />
    </>
  );
}
