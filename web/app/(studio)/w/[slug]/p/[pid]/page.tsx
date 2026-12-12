"use client";
// Studio editor: every action here becomes a JSON Patch sent to core.spec_patch (same path as the agent).
import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import AgentBox from "@/components/AgentBox";
import FlowPanel from "@/components/FlowPanel";
import SchemaForm from "@/components/SchemaForm";
import SiteView from "@/components/SiteView";
import Toast, { type ToastMsg } from "@/components/Toast";
import TopBar from "@/components/TopBar";
import { BlockView } from "@/components/blocks";
import { ApiError, get, tool, undo } from "@/lib/studio-api";
import * as P from "@/lib/patch";
import type { BlockManifest, ModuleManifest, Project, Spec } from "@/lib/studio-types";
import { useMe } from "@/lib/useMe";

const AUD: Record<string, string> = { teacher: "강사", student: "학생", parent: "학부모", public: "공개" };
type Loc = [number, number, number];

export default function Editor({ params }: { params: Promise<{ slug: string; pid: string }> }) {
  const { slug, pid } = use(params);
  const { me } = useMe();
  const [project, setProject] = useState<Project | null>(null);
  const [spec, setSpec] = useState<Spec | null>(null);
  const [pane, setPane] = useState<"blocks" | "canvas" | "side">("canvas"); // phones: one column at a time
  const narrow = () => typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches;
  const [rev, setRev] = useState(0);
  const [registry, setRegistry] = useState<ModuleManifest[]>([]);
  const [installed, setInstalled] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<any[]>([]);
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Loc | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [over, setOver] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [toast, setToast] = useState<ToastMsg>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [saveTpl, setSaveTpl] = useState(false);
  const [rtab, setRtab] = useState<"edit" | "flow">("edit");
  useEffect(() => { if (sel) setRtab("edit"); }, [sel]);

  const load = useCallback(async () => {
    const s = (await tool(slug, "core.spec_get", { project_id: pid })).output;
    setProject(s.project); setSpec(s.spec); setRev(s.rev);
    setHistory((await tool(slug, "core.spec_history", { project_id: pid })).output.history);
  }, [slug, pid]);

  const loadInstalled = useCallback(async () => {
    const cat = (await tool(slug, "core.module_catalog")).output.modules;
    setInstalled(new Set(cat.filter((m: any) => m.installed).map((m: any) => m.id)));
  }, [slug]);
  useEffect(() => {
    (async () => {
      setRegistry((await get<{ modules: ModuleManifest[] }>("/registry")).modules);
      await loadInstalled();
      await load();
    })().catch((e) => setErr(e.message));
  }, [slug, load, loadInstalled]);

  const blocks = useMemo(() => {
    const m: Record<string, BlockManifest & { module: string; moduleTitle: string }> = {};
    registry.forEach((mod) => mod.blocks.forEach((b) => (m[b.name] = { ...b, module: mod.id, moduleTitle: mod.title })));
    return m;
  }, [registry]);

  const apply = async (ops: P.Op[], message: string) => {
    if (!ops.length || !spec) return;
    setBusy(true); setErr("");
    try {
      const o = await tool(slug, "core.spec_patch", { project_id: pid, base_rev: rev, ops, message });
      setSpec(o.output.spec); setRev(o.output.rev);
      setToast({ text: message, undo: o.run_id ? async () => { await undo(slug, o.run_id!); await load(); } : undefined });
      setHistory((await tool(slug, "core.spec_history", { project_id: pid })).output.history);
    } catch (e: any) {
      if (e instanceof ApiError && e.code === "conflict") { await load(); setErr("다른 곳에서 먼저 바뀌어서 새로 불러왔어요. 다시 해 주세요."); }
      else setErr(e.message);
    } finally { setBusy(false); }
  };

  if (!me || !spec || !project) return <>{err && <p className="err wrap">{err}</p>}</>;
  const pg = spec.pages[Math.min(page, spec.pages.length - 1)];
  const pIdx = spec.pages.indexOf(pg);
  const palette = Object.values(blocks).filter((b) => b.audiences.includes(pg.audience));
  const selBlock = sel && sel[0] === pIdx ? pg.sections[sel[1]]?.blocks[sel[2]] : null;

  const onDrop = (e: React.DragEvent, s: number, b: number) => {
    e.preventDefault(); setOver(null);
    const fresh = e.dataTransfer.getData("text/x-new-block");
    const moving = e.dataTransfer.getData("text/x-move-block");
    if (fresh) apply(P.addBlock(spec, pIdx, s, b, fresh), `${blocks[fresh]?.title ?? fresh} 블록 추가`);
    else if (moving) {
      const from = moving.split(",").map(Number) as Loc;
      apply(P.moveBlock(from, [pIdx, s, b]), "블록 위치 이동");
      setSel(null);
    }
  };
  const Drop = ({ s, b }: { s: number; b: number }) => (
    <div className={`drop ${over === `${s}:${b}` ? "on" : ""}`} data-drop={`${s}:${b}`}
      onDragOver={(e) => { e.preventDefault(); setOver(`${s}:${b}`); }} onDragLeave={() => setOver(null)} onDrop={(e) => onDrop(e, s, b)} />
  );

  return (
    <>
      <TopBar name={me.name}>
        <Link href={`/w/${slug}`} className="muted">/ {slug}</Link>
        <b>{project.name}</b>
        <span className="tag" data-testid="rev">rev {rev}</span>
        {project.published_rev ? <span className="tag">게시 rev {project.published_rev}</span> : <span className="tag">미게시</span>}
        <span style={{ flex: 1 }} />
        <button className={`btn small ${mode === "edit" ? "primary" : ""}`} onClick={() => setMode("edit")}>편집</button>
        <button className={`btn small ${mode === "preview" ? "primary" : ""}`} onClick={() => setMode("preview")}>미리보기</button>
        <button className="btn small" onClick={() => setSaveTpl(true)}>템플릿으로 저장</button>
        <button className="btn small pen" onClick={() => setConfirmPublish(true)}>게시</button>
      </TopBar>
      <nav className="pane-tabs" data-testid="pane-tabs">
        {([["blocks", "페이지·블록"], ["canvas", "화면"], ["side", sel ? "블록 설정" : "설정·자동화"]] as const).map(([k, l]) => (
          <button key={k} className={pane === k ? "on" : ""} onClick={() => setPane(k)}>{l}</button>
        ))}
      </nav>
      <div className="editor" data-pane={pane}>
        <aside className="left">
          <h3>페이지</h3>
          {spec.pages.map((p, i) => (
            <button key={p.id} className="btn ghost small" style={{ display: "block", width: "100%", textAlign: "left", fontWeight: i === pIdx ? 700 : 400 }}
              onClick={() => { setPage(i); setSel(null); if (narrow()) setPane("canvas"); }}>
              {i === pIdx ? <span className="pen">✓ </span> : "· "}{p.title} <span className="muted">{AUD[p.audience]}</span>
            </button>
          ))}
          <select className="field small" style={{ marginTop: 6 }} value="" onChange={(e) => {
            if (!e.target.value) return;
            apply(P.addPage(spec, `${AUD[e.target.value]} 페이지`, e.target.value), `${AUD[e.target.value]} 페이지 추가`);
            setPage(spec.pages.length);
          }}>
            <option value="">+ 페이지 추가</option>
            {Object.entries(AUD).map(([k, v]) => <option key={k} value={k}>{v} 화면</option>)}
          </select>
          <div className="rule" />
          <h3>블록</h3>
          <p className="muted small" style={{ margin: "4px 0 8px" }}>끌어다 놓거나 눌러서 추가해요.</p>
          {palette.map((b) => {
            const on = installed.has(b.module);
            return (
              <div key={b.name} className={`palette-item ${on ? "" : "off"}`} draggable={on} data-block={b.name}
                title={on ? b.name : `${b.moduleTitle} 모듈을 먼저 켜 주세요`}
                onDragStart={(e) => e.dataTransfer.setData("text/x-new-block", b.name)}
                onClick={() => on && apply(P.addBlock(spec, pIdx, Math.max(0, pg.sections.length - 1), pg.sections.at(-1)?.blocks.length ?? 0, b.name), `${b.title} 블록 추가`).then(() => narrow() && setPane("canvas"))}>
                {b.title} <span className="muted small">{b.moduleTitle}</span>
              </div>
            );
          })}
          {!palette.length && <p className="muted small">이 화면에 둘 수 있는 블록이 없어요. 워크스페이스에서 모듈을 켜 주세요.</p>}
          <div className="rule" />
          <h3>테마</h3>
          <div className="col" style={{ marginTop: 8 }}>
            <label className="lbl">제목<input className="field" defaultValue={spec.meta.title} key={`t${rev}`}
              onBlur={(e) => e.target.value !== spec.meta.title && apply([{ op: "replace", path: "/meta/title", value: e.target.value }], "제목 변경")} /></label>
            <label className="lbl">펜 색<input type="color" value={spec.theme.accent}
              onChange={(e) => apply([{ op: "replace", path: "/theme/accent", value: e.target.value }], "펜 색 변경")} /></label>
            <label className="lbl">종이<select className="field" value={spec.theme.paper}
              onChange={(e) => apply([{ op: "replace", path: "/theme/paper", value: e.target.value }], "종이 변경")}>
              <option value="plain">흰 종이</option><option value="grid">모눈</option><option value="lined">줄</option></select></label>
            <label className="lbl">글꼴<select className="field" value={spec.theme.font}
              onChange={(e) => apply([{ op: "replace", path: "/theme/font", value: e.target.value }], "글꼴 변경")}>
              <option value="sans">고딕</option><option value="serif">명조</option><option value="hand">손글씨</option></select></label>
          </div>
        </aside>

        <main className={mode === "preview" ? "" : "grid-paper"}>
          <div style={{ marginBottom: 14 }}>
            <AgentBox ws={slug} projectId={pid} pageId={pg.id} compact onDone={async () => {
              await load();
              const cat = (await tool(slug, "core.module_catalog")).output.modules;
              setInstalled(new Set(cat.filter((m: any) => m.installed).map((m: any) => m.id)));
            }} />
          </div>
          {err && <p className="err" style={{ marginBottom: 10 }}>{err}</p>}
          {mode === "preview" ? <SiteView spec={spec} page={pg} ws={slug} role="teacher" /> : (
            <>
              <div className="spread" style={{ marginBottom: 12 }}>
                <h2><span className="hl">{pg.title}</span> <span className="muted small">{pg.path} · {AUD[pg.audience]} 화면</span></h2>
                <span className="row">
                  <button className="btn small" disabled={busy} onClick={() => apply(P.addSection(spec, pIdx, "one"), "섹션 추가")}>+ 섹션</button>
                  {spec.pages.length > 1 && <button className="btn ghost small" disabled={busy} onClick={() => { apply([{ op: "remove", path: `/pages/${pIdx}` }], `'${pg.title}' 페이지 삭제`); setPage(0); }}>페이지 삭제</button>}
                </span>
              </div>
              {pg.sections.map((s, si) => (
                <div key={s.id} className="section" data-section={s.id}>
                  <div className="spread small muted" style={{ marginBottom: 6 }}>
                    <span>섹션 {si + 1}</span>
                    <span className="row">
                      <select className="field small" style={{ width: 90, padding: "2px 6px" }} value={s.layout}
                        onChange={(e) => apply([{ op: "replace", path: `/pages/${pIdx}/sections/${si}/layout`, value: e.target.value }], "섹션 배치 변경")}>
                        <option value="one">1단</option><option value="two">2단</option><option value="grid">3열</option>
                      </select>
                      {pg.sections.length > 1 && <button className="btn ghost small" onClick={() => apply([{ op: "remove", path: `/pages/${pIdx}/sections/${si}` }], "섹션 삭제")}>×</button>}
                    </span>
                  </div>
                  {s.blocks.length === 0 ? (
                    <div className={`empty-drop ${over === `${si}:0` ? "on" : ""}`} data-drop={`${si}:0`}
                      onDragOver={(e) => { e.preventDefault(); setOver(`${si}:0`); }} onDragLeave={() => setOver(null)} onDrop={(e) => onDrop(e, si, 0)}>
                      여기에 블록을 놓으세요
                    </div>
                  ) : (
                    <div className={`section-blocks ${s.layout}`}>
                      {s.blocks.map((b, bi) => {
                        const isSel = !!sel && sel[0] === pIdx && sel[1] === si && sel[2] === bi;
                        return (
                          <div key={b.id}>
                            <Drop s={si} b={bi} />
                            <div className={`blk ${isSel ? "sel" : ""}`} draggable data-blk={b.id}
                              onDragStart={(e) => e.dataTransfer.setData("text/x-move-block", `${pIdx},${si},${bi}`)}
                              onDragOver={(e) => {
                                e.preventDefault();
                                const r = e.currentTarget.getBoundingClientRect();
                                setOver(`${si}:${e.clientY < r.top + r.height / 2 ? bi : bi + 1}`);
                              }}
                              onDrop={(e) => {
                                const r = e.currentTarget.getBoundingClientRect();
                                onDrop(e, si, e.clientY < r.top + r.height / 2 ? bi : bi + 1);
                              }}
                              onClick={() => { setSel([pIdx, si, bi]); if (narrow()) setPane("side"); }}>
                              <div className="blk-head"><span>{blocks[b.type]?.title ?? b.type}</span><span>{b.id}</span></div>
                              <div style={{ pointerEvents: "none" }}><BlockView block={b} ctx={{ ws: slug, role: "teacher" }} /></div>
                            </div>
                            {bi === s.blocks.length - 1 && <Drop s={si} b={bi + 1} />}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </>
          )}
        </main>

        <aside className="right">
          <div className="tabs" style={{ marginBottom: 12 }}>
            <button className={rtab === "edit" ? "on" : ""} onClick={() => setRtab("edit")}>설정·이력</button>
            <button className={rtab === "flow" ? "on" : ""} onClick={() => setRtab("flow")}>자동화{spec.flows.length ? ` ${spec.flows.length}` : ""}</button>
          </div>
          {rtab === "flow" ? (
            <FlowPanel slug={slug} pid={pid} spec={spec} registry={registry} installed={installed} apply={apply} onInstalled={loadInstalled} busy={busy} />
          ) : <>
          {selBlock && sel ? (
            <div className="stack">
              <div className="spread"><h3>{blocks[selBlock.type]?.title}</h3><button className="btn ghost small" onClick={() => { setSel(null); if (narrow()) setPane("canvas"); }}>닫기</button></div>
              <SchemaForm schema={blocks[selBlock.type]?.props_schema} value={selBlock.props} saving={busy}
                onSave={(v) => apply(P.setProps(sel[0], sel[1], sel[2], v), `${blocks[selBlock.type]?.title} 설정 변경`)} />
              <button className="btn pen small" onClick={() => { apply(P.removeBlock(...sel), `${blocks[selBlock.type]?.title} 블록 삭제`); setSel(null); }}>블록 삭제</button>
              <div className="rule" />
            </div>
          ) : <p className="muted small" style={{ marginBottom: 12 }}>블록을 누르면 여기서 설정해요.</p>}
          <h3>변경 이력</h3>
          <div style={{ marginTop: 6 }}>
            {history.map((h) => (
              <div key={h.rev} className="hist-item spread">
                <span>
                  {h.rev === rev ? <span className="check">✓ </span> : null}<b>{h.rev}</b> {h.message}
                  <br /><span className="muted">{h.author} · {h.via === "agent" ? "AI" : h.via} · {new Date(h.at).toLocaleTimeString("ko-KR")}{h.rev === project.published_rev ? " · 게시됨" : ""}</span>
                </span>
                {h.rev !== rev && <button className="btn ghost small" disabled={busy} onClick={async () => {
                  setBusy(true);
                  try { await tool(slug, "core.spec_restore", { project_id: pid, rev: h.rev }); await load(); setToast({ text: `${h.rev}번 버전으로 되돌렸어요.` }); }
                  catch (e: any) { setErr(e.message); } finally { setBusy(false); }
                }}>이 버전으로</button>}
              </div>
            ))}
          </div>
          </>}
        </aside>
      </div>

      {saveTpl && (
        <div style={{ position: "fixed", inset: 0, background: "rgb(0 0 0 / 35%)", display: "grid", placeItems: "center", zIndex: 40 }}>
          <form className="sheet col" style={{ width: 400 }} data-testid="save-template" onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            try {
              const o = await tool(slug, "platform.template_save", { project_id: pid, name: f.get("name"), description: f.get("desc") || "",
                visibility: f.get("pub") ? "public" : "private" });
              setSaveTpl(false);
              setToast({ text: o.summary, undo: o.run_id ? async () => { await undo(slug, o.run_id!); } : undefined });
            } catch (x: any) { setErr(x.message); setSaveTpl(false); }
          }}>
            <h2>템플릿으로 저장</h2>
            <p className="muted small">페이지·블록·자동화 구성만 저장해요. 학생·기록·파일 같은 데이터는 빠져요.</p>
            <input className="field" name="name" defaultValue={project.name} required />
            <input className="field" name="desc" placeholder="한 줄 설명" />
            <label className="row small"><input type="checkbox" name="pub" /> 다른 채널도 쓸 수 있게 공개</label>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={() => setSaveTpl(false)}>취소</button>
              <button className="btn primary">저장</button>
            </div>
          </form>
        </div>
      )}
      {confirmPublish && (
        <div style={{ position: "fixed", inset: 0, background: "rgb(0 0 0 / 35%)", display: "grid", placeItems: "center", zIndex: 40 }}>
          <div className="sheet" style={{ width: 380 }}>
            <h2>rev {rev}을 게시할까요?</h2>
            <p className="muted" style={{ margin: "8px 0 16px" }}>공개 화면(audience=공개)이 이 버전으로 바뀌어요. 게시는 언제든 이전 버전으로 다시 게시할 수 있어요.</p>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setConfirmPublish(false)}>취소</button>
              <button className="btn primary" onClick={async () => {
                setConfirmPublish(false);
                try {
                  const o = await tool(slug, "core.spec_publish", { project_id: pid, rev }, { approved: true });
                  setProject(o.output);
                  setToast({ text: `rev ${rev}을 게시했어요.` });
                  setHistory((await tool(slug, "core.spec_history", { project_id: pid })).output.history);
                } catch (e: any) { setErr(e.message); }
              }}>게시</button>
            </div>
          </div>
        </div>
      )}
      <Toast msg={toast} clear={() => setToast(null)} />
    </>
  );
}
