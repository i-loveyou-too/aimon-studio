"use client";
// CLASS board: the lesson's PDF/photo materials page by page, with pen strokes on top.
// Teacher: pen (검정·빨강·파랑), 형광펜, 획 지우개, 되돌리기, autosave per page (class.ink_save with a version check),
// 판서본 PDF, 학생에게 공개. Student: the same pages and strokes, read-only, plus the 판서본 download.
// Strokes are stored in page fractions (0..1) so phones, tablets and the PDF export draw the same thing.
import Link from "next/link";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import TopBar from "@/components/TopBar";
import Toast, { type ToastMsg } from "@/components/Toast";
import { fileUrl, tool, undo } from "@/lib/studio-api";
import { useMe } from "@/lib/useMe";

type Stroke = { c: string; w: number; hl?: boolean; p: [number, number][] };
type PageRef = { file_id: string; page: number; kind: "pdf" | "image"; w: number; h: number };
type Tool = "pen" | "hl" | "eraser";
const COLOR: Record<string, string> = { k: "#111111", r: "#d33b2c", b: "#2659cc", g: "#268c4d", y: "#ffe45c" };
const key = (f: string, p: number) => `${f}#${p}`;

let pdfjsP: Promise<any> | null = null;
function pdfjs() {
  if (!pdfjsP) pdfjsP = import("pdfjs-dist/legacy/build/pdf.mjs").then((m: any) => { m.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs"; return m; });
  return pdfjsP;
}

function drawStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[], W: number, H: number) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of strokes) {
    ctx.globalAlpha = s.hl ? 0.35 : 1;
    ctx.strokeStyle = ctx.fillStyle = COLOR[s.c] || COLOR.k;
    ctx.lineWidth = Math.max(0.6, s.w * W);
    if (s.p.length === 1) {
      ctx.beginPath();
      ctx.arc(s.p[0][0] * W, s.p[0][1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(s.p[0][0] * W, s.p[0][1] * H);
    for (const [x, y] of s.p.slice(1)) ctx.lineTo(x * W, y * H);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

export default function BoardPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  const { me } = useMe();
  const [role, setRole] = useState("");
  const [les, setLes] = useState<any>(null);
  const [pages, setPages] = useState<PageRef[]>([]);
  const [at, setAt] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [ink, setInk] = useState<Record<string, Stroke[]>>({});
  const [ver, setVer] = useState<Record<string, number>>({});
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState("");
  const [toolSel, setToolSel] = useState<Tool>("pen");
  const [color, setColor] = useState("k");
  const [size, setSize] = useState(0.003);
  const [toast, setToast] = useState<ToastMsg>(null);
  const [err, setErr] = useState("");
  const [summary, setSummary] = useState("");
  const staff = ["owner", "teacher", "assistant"].includes(role);

  const docs = useRef<Record<string, any>>({});
  const imgs = useRef<Record<string, HTMLImageElement>>({});
  const history = useRef<Record<string, Stroke[][]>>({});
  const wrap = useRef<HTMLDivElement>(null);
  const bg = useRef<HTMLCanvasElement>(null);
  const fg = useRef<HTMLCanvasElement>(null);
  const live = useRef<Stroke | null>(null);
  const penSeen = useRef(false);
  const [boxW, setBoxW] = useState(800);

  const loadLesson = useCallback(async () => {
    const w = (await tool(slug, "core.workspace_get")).output;
    setRole(w.role);
    const l = (await tool(slug, "class.lesson_get", { id })).output;
    setLes(l);
    setSummary(l.summary || "");
    const m: Record<string, Stroke[]> = {}, v: Record<string, number> = {};
    for (const k of l.ink) { m[key(k.file_id, k.page)] = k.strokes; v[key(k.file_id, k.page)] = k.version; }
    setInk(m); setVer(v); setDirty({});
    const list: PageRef[] = [];
    for (const f of l.files) {
      if (f.mime === "application/pdf") {
        if (!docs.current[f.id]) {
          const lib = await pdfjs();
          const bytes = await (await fetch(fileUrl(slug, f.id))).arrayBuffer();
          docs.current[f.id] = await lib.getDocument({ data: new Uint8Array(bytes) }).promise;
        }
        const doc = docs.current[f.id];
        for (let i = 1; i <= doc.numPages; i++) {
          const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
          list.push({ file_id: f.id, page: i, kind: "pdf", w: vp.width, h: vp.height });
        }
      } else {
        if (!imgs.current[f.id]) {
          const im = new Image();
          im.src = fileUrl(slug, f.id);
          await im.decode();
          imgs.current[f.id] = im;
        }
        const im = imgs.current[f.id];
        list.push({ file_id: f.id, page: 1, kind: "image", w: im.naturalWidth, h: im.naturalHeight });
      }
    }
    setPages(list);
  }, [slug, id]);
  useEffect(() => { loadLesson().catch((e) => setErr(e.message)); }, [loadLesson]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, [les]);

  const pg = pages[at];
  const k = pg ? key(pg.file_id, pg.page) : "";
  const W = Math.round(Math.max(200, boxW - 34) * zoom);
  const H = pg ? Math.round(W * pg.h / pg.w) : 0;
  const strokes = useMemo(() => ink[k] || [], [ink, k]);

  // background: the PDF page or the photo
  useEffect(() => {
    if (!pg || !bg.current) return;
    const dpr = window.devicePixelRatio || 1;
    const c = bg.current;
    c.width = W * dpr; c.height = H * dpr;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    let task: any = null;
    if (pg.kind === "image") ctx.drawImage(imgs.current[pg.file_id], 0, 0, W, H);
    else docs.current[pg.file_id]?.getPage(pg.page).then((p: any) => {
      const vp = p.getViewport({ scale: (W / pg.w) * dpr });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      task = p.render({ canvasContext: ctx, viewport: vp, canvas: c });
      task.promise.then(() => c.setAttribute("data-ready", k)).catch(() => {});
    });
    if (pg.kind === "image") c.setAttribute("data-ready", k);
    return () => { try { task?.cancel(); } catch {} };
  }, [pg, W, H, k]);

  const paintInk = useCallback(() => {
    const c = fg.current;
    if (!c || !pg) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== W * dpr || c.height !== H * dpr) { c.width = W * dpr; c.height = H * dpr; }
    const ctx = c.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawStrokes(ctx, live.current ? [...strokes, live.current] : strokes, W, H);
  }, [strokes, W, H, pg]);
  useEffect(() => { paintInk(); }, [paintInk]);

  // autosave: 0.8 s after the last change on a page
  const save = useCallback(async (pk: string) => {
    const [file_id, p] = pk.split("#");
    setSaving("저장 중…");
    try {
      const o = await tool(slug, "class.ink_save", { lesson_id: id, file_id, page: Number(p), strokes: ink[pk] || [], version: ver[pk] ?? null });
      setVer((v) => ({ ...v, [pk]: o.output.version }));
      setDirty((d) => ({ ...d, [pk]: false }));
      setSaving("저장됨");
    } catch (e: any) {
      if (e.status === 409) { setErr(e.message); await loadLesson(); } else setErr(e.message);
      setSaving("");
    }
  }, [slug, id, ink, ver, loadLesson]);
  useEffect(() => {
    const pending = Object.keys(dirty).filter((x) => dirty[x]);
    if (!pending.length) return;
    const t = setTimeout(() => pending.forEach((x) => save(x)), 800);
    return () => clearTimeout(t);
  }, [dirty, save]);

  const setPageInk = (next: Stroke[]) => {
    (history.current[k] ||= []).push(strokes);
    setInk((m) => ({ ...m, [k]: next }));
    setDirty((d) => ({ ...d, [k]: true }));
  };

  const pos = (e: React.PointerEvent): [number, number] => {
    const r = fg.current!.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) / r.width) * 1e4) / 1e4, Math.round(((e.clientY - r.top) / r.height) * 1e4) / 1e4];
  };
  const lastErase = useRef<[number, number] | null>(null);
  const erase = (pt: [number, number]) => {
    // stroke eraser: removes every stroke that passes within 12 px of the eraser's path since the last event
    const from = lastErase.current || pt;
    lastErase.current = pt;
    const steps = Math.max(1, Math.ceil(Math.hypot((pt[0] - from[0]) * W, (pt[1] - from[1]) * H) / 6));
    const probes = Array.from({ length: steps + 1 }, (_, i) => [from[0] + (pt[0] - from[0]) * i / steps, from[1] + (pt[1] - from[1]) * i / steps]);
    const keep = strokes.filter((s) => !probes.some((q) => near(s, q[0] * W, q[1] * H)));
    if (keep.length !== strokes.length) setPageInk(keep);
  };
  const near = (s: Stroke, px: number, py: number) => {
    const R = 12;
    return s.p.some(([x, y], i) => {
      const ax = x * W, ay = y * H;
      if (i === 0) return Math.hypot(ax - px, ay - py) < R;
      const bx = s.p[i - 1][0] * W, by = s.p[i - 1][1] * H, dx = ax - bx, dy = ay - by;
      const t = Math.max(0, Math.min(1, ((px - bx) * dx + (py - by) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(bx + t * dx - px, by + t * dy - py) < R + s.w * W / 2;
    });
  };
  const down = (e: React.PointerEvent) => {
    if (!staff) return;
    if (e.pointerType === "pen") penSeen.current = true;
    if (e.pointerType === "touch" && penSeen.current) return; // resting palm while writing with a pen
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (toolSel === "eraser") { lastErase.current = null; erase(pos(e)); return; }
    live.current = toolSel === "hl" ? { c: "y", w: 0.018, hl: true, p: [pos(e)] } : { c: color, w: size, p: [pos(e)] };
    paintInk();
  };
  const move = (e: React.PointerEvent) => {
    if (!staff || !(e.buttons & 1)) return;
    if (e.pointerType === "touch" && penSeen.current) return;
    if (toolSel === "eraser") { erase(pos(e)); return; }
    if (!live.current) return;
    const p = pos(e), last = live.current.p.at(-1)!;
    if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 0.0015) return;
    live.current.p.push(p);
    paintInk();
  };
  const up = () => {
    if (!live.current) return;
    const s = live.current;
    live.current = null;
    setPageInk([...strokes, s]);
  };
  const undoLocal = () => {
    const h = history.current[k];
    if (!h?.length) return;
    setInk((m) => ({ ...m, [k]: h.pop()! }));
    setDirty((d) => ({ ...d, [k]: true }));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select")) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") setAt((a) => Math.min(pages.length - 1, a + 1));
      if (e.key === "ArrowLeft" || e.key === "PageUp") setAt((a) => Math.max(0, a - 1));
      if ((e.metaKey || e.ctrlKey) && e.key === "z") { e.preventDefault(); undoLocal(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const flush = async () => { for (const x of Object.keys(dirty).filter((x) => dirty[x])) await save(x); };
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // one tool call at a time: a summary saved on blur and a click right after must not overwrite each other
  const act = (name: string, input: object) => {
    const run = queue.current.then(() => actNow(name, input));
    queue.current = run.catch(() => {});
    return run;
  };
  const actNow = async (name: string, input: object) => {
    setErr("");
    try {
      await flush();
      const o = await tool(slug, name, input);
      setToast({ text: o.summary || "완료했어요.", undo: o.undoable && o.run_id ? async () => { await undo(slug, o.run_id!); loadLesson(); } : undefined });
      setLes((await tool(slug, "class.lesson_get", { id })).output);
      return o;
    } catch (e: any) { setErr(e.message); }
  };

  if (!me) return null;
  return (
    <>
      <TopBar name={me.name}>
        <Link className="muted" href={`/w/${slug}`}>/ {slug}</Link>
        <Link className="muted" href={`/w/${slug}/class`}>/ {staff ? "수업" : "수업 자료실"}</Link>
        {les && <b>{les.title}</b>}
        {les && <span className="muted small">{les.date}</span>}
        {staff && les && (les.published_at ? <span className="pen small">✓ 학생 공개</span> : <span className="tag">비공개</span>)}
      </TopBar>
      <div className="board-page">
        {err && <p className="err" style={{ margin: "8px 16px" }}>{err}</p>}
        <div className="board-bar">
          {staff && (
            <span className="row" style={{ gap: 4 }} data-testid="pens">
              {(["k", "r", "b"] as const).map((c) => (
                <button key={c} title={{ k: "검정 펜", r: "빨강 펜", b: "파랑 펜" }[c]} className={`swatch ${toolSel === "pen" && color === c ? "on" : ""}`}
                  style={{ background: COLOR[c] }} onClick={() => { setToolSel("pen"); setColor(c); }} />
              ))}
              <button className={`btn ghost small ${toolSel === "hl" ? "on" : ""}`} onClick={() => setToolSel("hl")}><span className="hl">형광펜</span></button>
              <button className={`btn ghost small ${toolSel === "eraser" ? "on" : ""}`} onClick={() => setToolSel("eraser")}>지우개</button>
              <select className="field" value={size} onChange={(e) => setSize(Number(e.target.value))} style={{ width: 70 }} title="굵기">
                <option value={0.0018}>가늘게</option><option value={0.003}>보통</option><option value={0.006}>굵게</option>
              </select>
              <button className="btn ghost small" title="되돌리기 (Ctrl+Z)" onClick={undoLocal}>↶</button>
              <button className="btn ghost small" onClick={() => strokes.length && setPageInk([])}>이 쪽 지우기</button>
              <span className="muted small" data-testid="saving">{Object.values(dirty).some(Boolean) ? "고치는 중" : saving}</span>
            </span>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn ghost small" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}>−</button>
          <span className="small">{Math.round(zoom * 100)}%</span>
          <button className="btn ghost small" onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}>+</button>
          <button className="btn ghost small" onClick={() => setAt((a) => Math.max(0, a - 1))} disabled={at === 0}>‹</button>
          <span className="small" data-testid="pageno">{pages.length ? `${at + 1} / ${pages.length}` : "…"}</span>
          <button className="btn ghost small" onClick={() => setAt((a) => Math.min(pages.length - 1, a + 1))} disabled={at >= pages.length - 1}>›</button>
          <button className="btn ghost small" onClick={() => {
            const el = document.querySelector(".board-page") as HTMLElement;
            document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen?.().catch(() => {});
          }}>전체화면</button>
        </div>
        <div className="board-main">
          <div className="board-scroll" ref={wrap}>
            {pg && (
              <div className="board-sheet" style={{ width: W, height: H }}>
                <canvas ref={bg} style={{ width: W, height: H }} data-testid="board-bg" />
                <canvas ref={fg} style={{ width: W, height: H, touchAction: staff && !penSeen.current ? "none" : "pan-x pan-y pinch-zoom", cursor: staff ? (toolSel === "eraser" ? "cell" : "crosshair") : "default" }}
                  data-testid="board-ink" data-strokes={strokes.length}
                  onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
              </div>
            )}
            {les && !les.files.length && <p className="muted" style={{ padding: 20 }}>이 수업에는 자료가 없어요.</p>}
          </div>
          <aside className="board-side">
            <h3>쪽</h3>
            <ul className="plain small">
              {pages.map((p, i) => {
                const n = (ink[key(p.file_id, p.page)] || []).length;
                const f = les?.files.find((x: any) => x.id === p.file_id);
                return <li key={key(p.file_id, p.page)}><button className={`btn ghost small ${i === at ? "on" : ""}`} onClick={() => setAt(i)}>
                  {i + 1}. {f?.name?.replace(/\.(pdf|png|jpe?g|webp)$/i, "")}{p.kind === "pdf" ? ` ${p.page}쪽` : ""}{n ? <span className="pen"> ✓{n}</span> : null}
                </button></li>;
              })}
            </ul>
            <div className="rule" />
            {les?.board_file_id && <p style={{ margin: "0 0 12px" }}><a className="btn small" href={fileUrl(slug, les.board_file_id)} target="_blank" rel="noreferrer" data-testid="board-pdf">판서본 PDF 받기</a></p>}
            {staff && les && (
              <div className="stack" style={{ gap: 6, marginTop: 8 }}>
                <label className="lbl small">오늘 배운 것 (학생에게 보여요)
                  <textarea className="field" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)}
                    onBlur={() => summary !== (les.summary || "") && act("class.lesson_update", { id, changes: { summary } })} />
                </label>
                {les.student_names?.length ? <p className="muted small">학생: {les.student_names.join(", ")}</p> : <p className="pen small">학생이 없어요</p>}
                <button className="btn small" onClick={() => act("class.render", { id })}>판서본 PDF 만들기</button>
                {les.published_at
                  ? <button className="btn ghost small" onClick={() => act("class.unpublish", { id })}>학생 공개 끄기</button>
                  : <button className="btn small primary" onClick={() => act("class.publish", { id })}>학생에게 공개</button>}
                <p className="muted small">공개하면 이 수업 학생만 수업 자료실에서 자료와 판서를 봐요. 학부모에게는 보이지 않아요.</p>
              </div>
            )}
            {!staff && les?.summary && <><h3>오늘 배운 것</h3><p className="small">{les.summary}</p></>}
          </aside>
        </div>
      </div>
      <Toast msg={toast} clear={() => setToast(null)} />
    </>
  );
}
