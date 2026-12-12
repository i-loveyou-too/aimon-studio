"use client";

/**
 * 판서 화면: pages stacked vertically, each with three layers — 원본(PDF·사진·종이), 필기, 지금 그리는 획.
 * Only pages near the screen get canvases (iPad memory). Zoom never moves 필기: everything is stored in page units.
 *
 * Input: one Pointer Events path for mouse, touch and pen.
 *  - Once a pen (Apple Pencil 등) is seen, a finger always moves the page; the pen writes. No mode button needed.
 *  - Mouse: Space를 누른 채 드래그 or 가운데 버튼 = 이동, ⌘/Ctrl + 휠 = 확대.
 *  - Two fingers: pinch to zoom.
 */
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ink, InkItem, LayoutItem } from "@/lib/class/api";
import { drawInk, drawItem, ERASER_RADIUS, hits, newId, pageSizes, penPiece, penStyle, simplify, smoothPressure, visibleLayout, type PageSize } from "@/lib/class/ink";
import { baseInfo, paintBase, type Base } from "@/lib/class/pdf";
import { HandBox } from "@/components/v2/hand";

export type ToolKind = "pen" | "hl" | "eraser" | "line" | "arrow" | "rect" | "circle" | "text" | "select" | "pan";
export type Tool = { kind: ToolKind; color: string; width: number; hlColor: string; hlWidth: number; textSize: number };

export type Commit = { add?: InkItem[]; remove?: InkItem[] };

export type BoardViewHandle = {
  scrollToPage: (key: string, ratio?: number) => void;
  scroller: () => HTMLDivElement | null;
  fitZoom: () => number;
  currentPage: () => string | null;
};

type Props = {
  base: Base;
  layout: LayoutItem[];
  inks: Record<string, Ink | undefined>;
  tool: Tool | null; // null = 보기 전용 (학생 화면)
  zoom: number;
  onZoom: (z: number) => void;
  onCommit?: (key: string, c: Commit) => void;
  onCurrent?: (key: string, scrollRatio: number) => void;
  marks?: Record<string, string>; // page key → "미해결 15번"
  spaceHeld?: boolean;
  /** 펜을 0.5초 멈추면 직선·도형으로 보정 (설정에서 끌 수 있음) */
  autoShape?: boolean;
  /** latest ink of a page, including strokes React has not caught up with yet (hit tests: 지우개, 선택) */
  inkOf?: (key: string) => Ink | undefined;
};

/** After the pen lifts, touches are still treated as a resting palm for this long. */
const PALM_GRACE_MS = 700;

const MIN_Z = 0.3;
const MAX_Z = 4;
const GAP = 18;

function canvasScale(size: PageSize, zoom: number): number {
  const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, 2);
  let k = zoom * dpr;
  const maxSide = 4096;
  const maxArea = 12_000_000;
  k = Math.min(k, maxSide / size.w, maxSide / size.h, Math.sqrt(maxArea / (size.w * size.h)));
  return k;
}

type Live = {
  key: string;
  id: number;
  pointerType: string;
  kind: ToolKind;
  pts: number[];
  /** pen pieces already on the live canvas (incremental drawing) */
  drawn: number;
  /** the live canvas must be cleared and redrawn (shape preview, correction, highlighter) */
  dirtyAll: boolean;
  start: [number, number];
  last: [number, number];
  erased: Map<string, InkItem>;
  straight?: boolean;
  correctedShape?: "circle" | "rect" | "triangle";
  holdTimer?: ReturnType<typeof setTimeout>;
  /** where the hold timer was armed; pen jitter under 3px on screen does not restart it */
  holdAt?: [number, number];
  /** canvas scale the drawn pieces were painted at (a zoom change mid-stroke needs a full redraw) */
  drawnK: number;
  /** eraser hits not yet shown; flushed once per frame instead of a React update per pointer event */
  eraseDirty?: boolean;
  lastMoveAt: number;
};

/** 판서 중 글자·버튼 문구가 선택되지 않게 할 때, 터치 기본 동작을 그대로 둘 요소. */
const INTERACTIVE = "button, input, textarea, select, a, label, [data-allow-touch]";
type StickerInk = Extract<InkItem, { t: "sticker" }>;

function lineLike(pts: number[]): boolean {
  if (pts.length < 9) return false;
  const ax = pts[0], ay = pts[1], bx = pts[pts.length - 3], by = pts[pts.length - 2];
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 20) return false; // 짧은 획(마이너스, 분수선 일부)은 그대로
  let max = 0;
  for (let i = 3; i < pts.length - 3; i += 3) {
    max = Math.max(max, Math.abs((by - ay) * pts[i] - (bx - ax) * pts[i + 1] + bx * ay - by * ax) / len);
  }
  return max < Math.min(5, len * 0.07);
}

function snappedEnd(a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const step = Math.PI / 4;
  const angle = Math.atan2(dy, dx), snap = Math.round(angle / step) * step;
  return len > 0 && Math.abs(angle - snap) < Math.PI / 30 ? [a[0] + len * Math.cos(snap), a[1] + len * Math.sin(snap)] : b;
}

function heldShape(pts: number[]): "circle" | "rect" | "triangle" | null {
  if (pts.length < 36) return null;
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i < pts.length; i += 3) { xs.push(pts[i]); ys.push(pts[i + 1]); }
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = x1 - x0, h = y1 - y0;
  if (w < 26 || h < 26 || Math.hypot(xs[0] - xs[xs.length - 1], ys[0] - ys[ys.length - 1]) > Math.min(w, h) * 0.28) return null;
  const radial = xs.map((x, i) => Math.hypot((x - (x0 + x1) / 2) / (w / 2), (ys[i] - (y0 + y1) / 2) / (h / 2)));
  if (radial.filter((v) => Math.abs(v - 1) < 0.24).length / radial.length > 0.85) return "circle";
  const corners = simplify(pts, Math.min(w, h) * 0.085);
  const n = corners.length / 3;
  if (n === 4 || n === 5) return n === 4 ? "triangle" : "rect";
  return null;
}

export const BoardView = forwardRef<BoardViewHandle, Props>(function BoardView(
  { base, layout, inks, tool, zoom, onZoom, onCommit, onCurrent, marks, spaceHeld, autoShape = true, inkOf },
  ref,
) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const vis = useMemo(() => visibleLayout(layout), [layout]);
  const sizes = useMemo(() => pageSizes(vis, baseInfo(base)), [vis, base]);
  const maxW = useMemo(() => Math.max(...sizes.map((s) => s.w), 100), [sizes]);
  const liveCanvases = useRef(new Map<string, HTMLCanvasElement>());
  // page key → paints one finished item straight onto that page's ink canvas (no React round trip)
  const inkPainters = useRef(new Map<string, (it: InkItem) => void>());
  const raf = useRef<number | null>(null);
  const penActive = useRef(false);
  const lastPenUp = useRef(0);
  // touches that landed while the pen was writing: ignored until they lift (resting palm)
  const palmIds = useRef(new Set<number>());
  // latest props for window-level listeners and timers
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const autoShapeRef = useRef(autoShape);
  autoShapeRef.current = autoShape;
  const pageEls = useRef(new Map<string, HTMLDivElement>());
  const [erasing, setErasing] = useState<{ key: string; ids: Set<string> } | null>(null);
  const [textEdit, setTextEdit] = useState<{ key: string; x: number; y: number; value: string; replace?: InkItem } | null>(null);
  const [selected, setSelected] = useState<{ key: string; it: StickerInk } | null>(null);
  const stickerDrag = useRef<{ id: number; key: string; original: StickerInk; start: [number, number]; current: StickerInk } | null>(null);
  const penSeen = useRef(false);
  const live = useRef<Live | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const pan = useRef<{ id: number; x: number; y: number; sl: number; st: number } | null>(null);
  const pinch = useRef<{ d: number; z: number; cx: number; cy: number } | null>(null);
  const anchor = useRef<{ fx: number; fy: number; cx: number; cy: number } | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const fitZoom = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return 1;
    return Math.max(MIN_Z, Math.min(MAX_Z, (el.clientWidth - 40) / maxW));
  }, [maxW]);

  const currentPage = useCallback((): string | null => {
    const el = scrollerRef.current;
    if (!el) return null;
    const mid = el.getBoundingClientRect().top + el.clientHeight * 0.35;
    let best: string | null = null;
    let bestD = Infinity;
    pageEls.current.forEach((p, key) => {
      const r = p.getBoundingClientRect();
      const d = mid < r.top ? r.top - mid : mid > r.bottom ? mid - r.bottom : 0;
      if (d < bestD) {
        bestD = d;
        best = key;
      }
    });
    return best;
  }, []);

  useImperativeHandle(ref, () => ({
    scrollToPage(key, ratio) {
      const el = scrollerRef.current;
      const p = pageEls.current.get(key);
      if (!el || !p) return;
      const top = p.offsetTop - 12 + (ratio ? ratio * p.offsetHeight : 0);
      el.scrollTo({ top, behavior: "auto" });
    },
    scroller: () => scrollerRef.current,
    fitZoom,
    currentPage,
  }));

  // keep the point under the cursor/fingers still while zooming
  const zoomAt = useCallback(
    (next: number, clientX: number, clientY: number) => {
      const el = scrollerRef.current;
      if (!el) return;
      const z = Math.max(MIN_Z, Math.min(MAX_Z, next));
      const r = el.getBoundingClientRect();
      const cx = clientX - r.left, cy = clientY - r.top;
      anchor.current = { fx: (el.scrollLeft + cx) / zoomRef.current, fy: (el.scrollTop + cy) / zoomRef.current, cx, cy };
      onZoom(Math.round(z * 100) / 100);
    },
    [onZoom],
  );

  // Keep the same spot of the same page on screen when the board is resized
  // (focus mode on/off, rotation, Safari toolbars). At fit zoom the page is refitted.
  const viewAnchor = useRef<{ key: string; dy: number; fx: number } | null>(null);
  const resizeRestore = useRef<{ key: string; dy: number; fx: number } | null>(null);
  const restoreView = useCallback((a: { key: string; dy: number; fx: number }) => {
    const el = scrollerRef.current;
    const p = pageEls.current.get(a.key);
    if (!el || !p) return;
    el.scrollTop = p.offsetTop + a.dy * zoomRef.current;
    el.scrollLeft = Math.max(0, a.fx * (el.scrollWidth - el.clientWidth));
  }, []);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const r = resizeRestore.current;
    if (el && r) {
      resizeRestore.current = null;
      restoreView(r);
      return;
    }
    const a = anchor.current;
    if (!el || !a) return;
    anchor.current = null;
    el.scrollLeft = a.fx * zoom - a.cx;
    el.scrollTop = a.fy * zoom - a.cy;
  }, [zoom, restoreView]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let frame = 0;
    const remember = () => {
      frame = 0;
      const k = currentPage();
      const p = k ? pageEls.current.get(k) : null;
      if (!k || !p) return;
      const sx = el.scrollWidth - el.clientWidth;
      viewAnchor.current = { key: k, dy: (el.scrollTop - p.offsetTop) / zoomRef.current, fx: sx > 0 ? el.scrollLeft / sx : 0.5 };
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(remember);
    };
    remember();
    let w = el.clientWidth, h = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w && el.clientHeight === h) return;
      const prevFit = Math.max(MIN_Z, Math.min(MAX_Z, (w - 40) / maxW));
      w = el.clientWidth;
      h = el.clientHeight;
      const a = viewAnchor.current;
      if (!a) return;
      const wasFit = Math.abs(zoomRef.current - prevFit) < 0.015;
      const next = Math.round(fitZoom() * 100) / 100;
      if (wasFit && Math.abs(next - zoomRef.current) >= 0.01) {
        resizeRestore.current = a;
        onZoom(next);
      } else restoreView(a);
    });
    ro.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [currentPage, fitZoom, maxW, onZoom, restoreView]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomAt(zoomRef.current * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // current page for 마지막 위치
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !onCurrent) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const on = () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        const k = currentPage();
        const page = k ? pageEls.current.get(k) : null;
        if (k && page) {
          const scrollerTop = el.getBoundingClientRect().top;
          const pageTop = page.getBoundingClientRect().top - scrollerTop + el.scrollTop;
          const ratio = Math.max(0, Math.min(1, (el.scrollTop - pageTop) / Math.max(1, page.offsetHeight)));
          onCurrent(k, ratio);
        }
      }, 250);
    };
    el.addEventListener("scroll", on, { passive: true });
    return () => {
      el.removeEventListener("scroll", on);
      if (t) clearTimeout(t);
    };
  }, [onCurrent, currentPage]);

  function pagePoint(key: string, clientX: number, clientY: number): [number, number] {
    const p = pageEls.current.get(key)!;
    const r = p.getBoundingClientRect();
    return [(clientX - r.left) / zoomRef.current, (clientY - r.top) / zoomRef.current];
  }

  /** Draw the stroke in progress. Runs at most once per frame; pen strokes are drawn incrementally. */
  function renderLive() {
    raf.current = null;
    const L = live.current;
    const t = toolRef.current;
    if (!L || !t) return;
    const c = liveCanvases.current.get(L.key);
    if (!c) return;
    const ctx = c.getContext("2d")!;
    const k = Number(c.dataset.k || 1);
    if (L.eraseDirty) {
      L.eraseDirty = false;
      setErasing({ key: L.key, ids: new Set(Array.from(L.erased.keys())) });
    }
    const incremental = L.kind === "pen" && !L.straight && !L.correctedShape;
    if (incremental && !L.dirtyAll && (L.drawnK === k || L.drawnK === 0)) {
      L.drawnK = k;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      penStyle(ctx, t.color);
      const n = L.pts.length / 3;
      if (n === 1 && L.drawn === 0) {
        ctx.beginPath();
        ctx.arc(L.pts[0], L.pts[1], t.width / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      // pieces 0..n-2 are final once point n-1 exists; the end piece waits for pen up
      for (let i = L.drawn; i <= n - 2; i++) penPiece(ctx, L.pts, i, n, t.width);
      L.drawn = Math.max(L.drawn, n - 1);
      return;
    }
    L.dirtyAll = false;
    L.drawn = 0;
    L.drawnK = k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const it = buildItem(L, t, true);
    if (it) drawItem(ctx, it);
    if (L.kind === "eraser") {
      ctx.strokeStyle = "rgba(0,0,0,.35)";
      ctx.lineWidth = 1 / k;
      ctx.beginPath();
      ctx.arc(L.last[0], L.last[1], ERASER_RADIUS, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function scheduleLive(full = false) {
    const L = live.current;
    if (L && full) L.dirtyAll = true;
    if (raf.current == null) raf.current = requestAnimationFrame(renderLive);
  }

  function clearLive(key: string) {
    const c = liveCanvases.current.get(key);
    if (!c) return;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
  }

  function capture(el: Element, id: number) {
    // Safari/Chrome throw if the pointer already lifted (busy main thread). The stroke must survive that.
    try {
      el.setPointerCapture(id);
    } catch {
      /* window listeners below still end the stroke */
    }
  }

  function palmTime(): boolean {
    return penSeen.current && (penActive.current || performance.now() - lastPenUp.current < PALM_GRACE_MS);
  }

  function isPan(e: React.PointerEvent): boolean {
    if (!tool) return true;
    if (tool.kind === "pan" || spaceHeld || e.button === 1) return true;
    if (e.pointerType === "touch" && penSeen.current) return true;
    return false;
  }

  // iPad(애플펜슬 손글씨 입력·길게 누르기)와 마우스 드래그가 화면의 글자를 선택하지 않도록
  // 판서 영역의 터치 기본 동작을 막아요. 버튼·입력칸은 그대로 둬요.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !tool) return;
    const block = (e: Event) => {
      const t = e.target as Element | null;
      if (t && t.closest?.(INTERACTIVE)) return;
      if (e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchstart", block, { passive: false });
    el.addEventListener("touchmove", block, { passive: false });
    el.addEventListener("selectstart", block);
    el.addEventListener("dragstart", block);
    return () => {
      el.removeEventListener("touchstart", block);
      el.removeEventListener("touchmove", block);
      el.removeEventListener("selectstart", block);
      el.removeEventListener("dragstart", block);
    };
  }, [tool]);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!tool) return; // 보기 전용 (학생): 브라우저 기본 스크롤·확대 그대로
    if (!(e.target as Element).closest?.(INTERACTIVE)) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) sel.removeAllRanges();
    }
    if (e.pointerType === "pen") {
      penSeen.current = true;
      // the pen always wins: a palm that was moving the page or pinching stops right here
      pan.current = null;
      pinch.current = null;
      pointers.current.forEach((v, id) => v.type === "touch" && palmIds.current.add(id));
      pointers.current.clear();
      if (live.current && live.current.pointerType === "pen" && live.current.id !== e.pointerId) finishStroke(live.current, false);
    } else if (e.pointerType === "touch" && (palmTime() || palmIds.current.has(e.pointerId))) {
      // resting palm while writing: never pans, pinches or cancels the stroke
      palmIds.current.add(e.pointerId);
      return;
    }
    if (textEdit) return; // finish typing first (blur commits)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    const touches = Array.from(pointers.current.values()).filter((p) => p.type === "touch");
    if (touches.length === 2 && e.pointerType === "touch") {
      // second finger (no pen in use): cancel a finger stroke, start pinch
      if (live.current && live.current.pointerType === "touch") {
        if (live.current.holdTimer) clearTimeout(live.current.holdTimer);
        clearLive(live.current.key);
        live.current = null;
        setErasing(null);
      }
      stickerDrag.current = null;
      setSelected(null);
      pan.current = null;
      const [a, b] = touches;
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y), z: zoomRef.current, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      return;
    }
    const el = scrollerRef.current!;
    if (isPan(e)) {
      pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
      capture(e.currentTarget, e.pointerId);
      return;
    }
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const pageEl = (e.target as Element).closest("[data-page-key]") as HTMLElement | null;
    if (!pageEl || !tool) return;
    const key = pageEl.dataset.pageKey!;
    const [x, y] = pagePoint(key, e.clientX, e.clientY);
    if (tool.kind === "select") {
      const hit = [...((inkOf?.(key) ?? inks[key])?.items ?? [])].reverse().find((it): it is StickerInk => it.t === "sticker" && hits(it, x, y, 2));
      setSelected(hit ? { key, it: hit } : null);
      if (hit) {
        e.preventDefault();
        stickerDrag.current = { id: e.pointerId, key, original: hit, start: [x, y], current: hit };
        capture(e.currentTarget, e.pointerId);
      }
      return;
    }
    if (tool.kind === "text") {
      e.preventDefault();
      const hit = ((inkOf?.(key) ?? inks[key])?.items ?? []).find((it) => it.t === "text" && hits(it, x, y, 2));
      if (hit && hit.t === "text") setTextEdit({ key, x: hit.at[0], y: hit.at[1], value: hit.text, replace: hit });
      else setTextEdit({ key, x, y: y - tool.textSize * 0.6, value: "" });
      return;
    }
    e.preventDefault();
    const p = e.pointerType === "pen" ? e.pressure || 0.5 : 0.5;
    // create the stroke first, then capture — a failed capture can no longer lose the stroke
    live.current = { key, id: e.pointerId, pointerType: e.pointerType, kind: tool.kind, pts: [x, y, p], drawn: 0, drawnK: 0, dirtyAll: tool.kind !== "pen", start: [x, y], last: [x, y], erased: new Map(), holdAt: [x, y], lastMoveAt: performance.now() };
    if (e.pointerType === "pen") penActive.current = true;
    capture(e.currentTarget, e.pointerId);
    if (tool.kind === "eraser") eraseAt(key, x, y);
    scheduleLive();
  }

  function eraseAt(key: string, x: number, y: number) {
    const L = live.current!;
    const r = ERASER_RADIUS / Math.max(0.6, Math.min(1.6, zoomRef.current));
    let changed = false;
    for (const it of (inkOf?.(key) ?? inks[key])?.items ?? []) {
      if (!L.erased.has(it.id) && hits(it, x, y, r)) {
        L.erased.set(it.id, it);
        changed = true;
      }
    }
    if (changed) L.eraseDirty = true;
  }

  /** Hold-to-correct: only checked once the pen has been still for 0.5 s — never on every move. */
  function armHold(L: Live) {
    if (!autoShapeRef.current || L.kind !== "pen" || L.straight || L.correctedShape) {
      if (L.holdTimer) clearTimeout(L.holdTimer);
      L.holdTimer = undefined;
      return;
    }
    // a resting pen still sends tiny moves: only movement over 3px on screen restarts the 0.5 s wait
    const [hx, hy] = L.holdAt ?? L.last;
    if (L.holdTimer && Math.hypot(L.last[0] - hx, L.last[1] - hy) * zoomRef.current <= 3) return;
    if (L.holdTimer) clearTimeout(L.holdTimer);
    L.holdAt = L.last;
    L.holdTimer = setTimeout(() => {
      L.holdTimer = undefined;
      if (live.current !== L) return;
      if (lineLike(L.pts)) {
        L.straight = true;
        L.last = snappedEnd(L.start, L.last);
      } else {
        const shape = heldShape(L.pts);
        if (!shape) return;
        L.correctedShape = shape;
      }
      scheduleLive(true);
    }, 500);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "touch" && palmIds.current.has(e.pointerId)) return;
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    const L = live.current;
    if (L && L.id === e.pointerId) {
      e.preventDefault();
      const evs = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [];
      const list = evs.length ? evs : [e.nativeEvent];
      let moved = false;
      for (const ev of list) {
        const [x, y] = pagePoint(L.key, ev.clientX, ev.clientY);
        if (L.straight) {
          L.last = snappedEnd(L.start, [x, y]);
          moved = true;
          continue;
        }
        L.last = [x, y];
        if (L.kind === "pen" || L.kind === "hl") {
          const lx = L.pts[L.pts.length - 3], ly = L.pts[L.pts.length - 2];
          if (Math.hypot(x - lx, y - ly) * zoomRef.current < 0.6) continue;
          const raw = ev.pointerType === "pen" ? ev.pressure || 0.5 : 0.5;
          L.pts.push(x, y, ev.pointerType === "pen" ? smoothPressure(L.pts[L.pts.length - 1], raw) : 0.5);
          moved = true;
        } else if (L.kind === "eraser") eraseAt(L.key, x, y);
        else moved = true;
      }
      if (moved) {
        L.lastMoveAt = performance.now();
        armHold(L);
      }
      scheduleLive(L.kind !== "pen" || !!L.straight || !!L.correctedShape);
      return;
    }
    if (pinch.current) {
      const t = Array.from(pointers.current.values()).filter((p) => p.type === "touch");
      if (t.length >= 2) {
        const d = Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y);
        const cx = (t[0].x + t[1].x) / 2, cy = (t[0].y + t[1].y) / 2;
        const el = scrollerRef.current!;
        el.scrollLeft -= cx - pinch.current.cx;
        el.scrollTop -= cy - pinch.current.cy;
        pinch.current.cx = cx;
        pinch.current.cy = cy;
        const next = pinch.current.z * (d / Math.max(10, pinch.current.d));
        if (Math.abs(next - zoomRef.current) > 0.02) zoomAt(next, cx, cy);
      }
      return;
    }
    if (pan.current && pan.current.id === e.pointerId) {
      const el = scrollerRef.current!;
      el.scrollLeft = pan.current.sl - (e.clientX - pan.current.x);
      el.scrollTop = pan.current.st - (e.clientY - pan.current.y);
      return;
    }
    const drag = stickerDrag.current;
    if (drag && drag.id === e.pointerId) {
      e.preventDefault();
      const [x, y] = pagePoint(drag.key, e.clientX, e.clientY);
      drag.current = { ...drag.original, at: [drag.original.at[0] + x - drag.start[0], drag.original.at[1] + y - drag.start[1]] };
      setSelected({ key: drag.key, it: drag.current });
      setErasing({ key: drag.key, ids: new Set([drag.original.id]) });
      const c = liveCanvases.current.get(drag.key);
      if (c) {
        const ctx = c.getContext("2d")!, k = Number(c.dataset.k || 1);
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
        ctx.setTransform(k, 0, 0, k, 0, 0); drawItem(ctx, drag.current);
      }
    }
  }

  /**
   * End a stroke. `keep` = commit what was drawn (pointerup, and also pointercancel / lost capture for
   * pen strokes, so a system interruption never throws away ink). The finished item is painted onto the
   * page's ink canvas right away, then handed to React/save — the next stroke never waits for either.
   */
  function finishStroke(L: Live, keep: boolean) {
    if (live.current === L) live.current = null;
    if (L.holdTimer) clearTimeout(L.holdTimer);
    if (raf.current != null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    if (L.pointerType === "pen") {
      penActive.current = false;
      lastPenUp.current = performance.now();
    }
    const t = toolRef.current;
    if (L.kind === "eraser") {
      clearLive(L.key);
      setErasing(null);
      if (keep && L.erased.size) commitRef.current?.(L.key, { remove: Array.from(L.erased.values()) });
      return;
    }
    const it = keep && t ? buildItem(L, t, false) : null;
    if (it) inkPainters.current.get(L.key)?.(it); // on the ink layer before the live layer is cleared: no flicker
    clearLive(L.key);
    if (it) commitRef.current?.(L.key, { add: [it] });
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement> | PointerEvent) {
    const cancelled = e.type === "pointercancel";
    pointers.current.delete(e.pointerId);
    if (palmIds.current.delete(e.pointerId)) return;
    const L = live.current;
    if (L && L.id === e.pointerId) {
      if (!cancelled) {
        const [x, y] = pagePoint(L.key, e.clientX, e.clientY);
        if ((L.kind === "pen" || L.kind === "hl") && !L.straight && !L.correctedShape) {
          const lx = L.pts[L.pts.length - 3], ly = L.pts[L.pts.length - 2];
          if (Math.hypot(x - lx, y - ly) * zoomRef.current >= 0.6) L.pts.push(x, y, L.pts[L.pts.length - 1]); // the last point is never lost
        } else if (!L.straight) L.last = [x, y];
      }
      // finger strokes that get cancelled are dropped (a pinch began); pen strokes keep what was written
      finishStroke(L, !cancelled || (L.pointerType === "pen" && L.pts.length >= 6));
      return;
    }
    const drag = stickerDrag.current;
    if (drag && drag.id === e.pointerId) {
      stickerDrag.current = null;
      clearLive(drag.key);
      setErasing(null);
      if (Math.hypot(drag.current.at[0] - drag.original.at[0], drag.current.at[1] - drag.original.at[1]) > 1 && !cancelled) {
        const moved = { ...drag.current, id: newId() };
        commitRef.current?.(drag.key, { remove: [drag.original], add: [moved] });
        setSelected({ key: drag.key, it: moved });
      } else setSelected({ key: drag.key, it: drag.original });
      return;
    }
    if (pinch.current) {
      if (Array.from(pointers.current.values()).filter((p) => p.type === "touch").length < 2) pinch.current = null;
      return;
    }
    if (pan.current && pan.current.id === e.pointerId) pan.current = null;
  }

  // Pointer ends can land outside the board (toolbar, header) or arrive without capture. Listen on the
  // window so no stroke, pan or pinch is ever left hanging — a stale touch used to freeze the pen.
  const upRef = useRef(onPointerUp);
  upRef.current = onPointerUp;
  useEffect(() => {
    const end = (e: PointerEvent) => {
      if (live.current?.id === e.pointerId || pointers.current.has(e.pointerId) || palmIds.current.has(e.pointerId) || pan.current?.id === e.pointerId) upRef.current(e);
    };
    const lost = (e: PointerEvent) => {
      // capture lost before pointerup (Safari can do this mid-stroke): keep listening via window; a pen
      // stroke whose pointer is no longer down is finished with what was drawn
      const L = live.current;
      if (L && L.id === e.pointerId && e.buttons === 0 && e.pointerType === "pen") finishStroke(L, true);
    };
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("lostpointercapture", lost, true);
    return () => {
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("lostpointercapture", lost, true);
    };
  }, []);

  useEffect(() => () => {
    if (raf.current != null) cancelAnimationFrame(raf.current);
  }, []);

  function commitText() {
    if (!textEdit || !tool) return;
    const v = textEdit.value.replace(/\s+$/g, "");
    const c: Commit = {};
    if (textEdit.replace) c.remove = [textEdit.replace];
    if (v) {
      const old = textEdit.replace && textEdit.replace.t === "text" ? textEdit.replace : null;
      c.add = [{ id: newId(), t: "text", c: old?.c ?? tool.color, size: old?.size ?? tool.textSize, at: [textEdit.x, textEdit.y], text: v.slice(0, 2000) }];
    }
    if (c.add || c.remove) onCommit?.(textEdit.key, c);
    setTextEdit(null);
  }

  function editSticker(action: "rotate" | "grow" | "shrink" | "duplicate" | "delete" | "color", color?: string) {
    if (!selected) return;
    const old = selected.it;
    if (action === "delete") { onCommit?.(selected.key, { remove: [old] }); setSelected(null); return; }
    const next: StickerInk = { ...old, id: newId(),
      rot: action === "rotate" ? old.rot + Math.PI / 12 : old.rot,
      size: action === "grow" ? Math.min(96, old.size * 1.2) : action === "shrink" ? Math.max(16, old.size / 1.2) : old.size,
      c: action === "color" ? color || old.c : old.c,
      at: action === "duplicate" ? [old.at[0] + 16, old.at[1] + 16] : old.at };
    onCommit?.(selected.key, action === "duplicate" ? { add: [next] } : { remove: [old], add: [next] });
    setSelected({ key: selected.key, it: next });
  }

  const cursor = !tool
    ? "default"
    : tool.kind === "pan" || spaceHeld
      ? "grab"
      : tool.kind === "text"
        ? "text"
        : tool.kind === "eraser"
          ? "cell"
          : "crosshair";

  return (
    <div
      ref={scrollerRef}
      className="class-scroller relative h-full w-full overflow-auto bg-[#E9E9EC]"
      style={{
        cursor,
        touchAction: tool ? "none" : "pan-x pan-y pinch-zoom",
        ...(tool ? { userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none" } : null),
      } as React.CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onContextMenu={(e) => tool && e.preventDefault()}
    >
      <div className="mx-auto flex w-max min-w-full flex-col items-center" style={{ padding: `${GAP}px 20px 40vh`, gap: GAP }}>
        {vis.map((it, i) => (
          <PageView
            key={it.key}
            item={it}
            index={i}
            size={sizes[i]}
            zoom={zoom}
            base={base}
            ink={inks[it.key]}
            hidden={erasing?.key === it.key ? erasing.ids : null}
            mark={marks?.[it.key]}
            registerEl={(el) => (el ? pageEls.current.set(it.key, el) : pageEls.current.delete(it.key))}
            registerLive={(c) => (c ? liveCanvases.current.set(it.key, c) : liveCanvases.current.delete(it.key))}
            registerPainter={(fn) => (fn ? inkPainters.current.set(it.key, fn) : inkPainters.current.delete(it.key))}
            scroller={scrollerRef}
          >
            {textEdit && textEdit.key === it.key && tool ? (
              <textarea
                autoFocus
                aria-label="텍스트 입력"
                value={textEdit.value}
                onChange={(e) => setTextEdit({ ...textEdit, value: e.target.value })}
                onBlur={commitText}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setTextEdit(null);
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commitText();
                  e.stopPropagation();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                rows={Math.max(1, textEdit.value.split("\n").length)}
                className="absolute z-20 resize-none rounded border border-dashed border-[#1F4FD1] bg-white/80 p-0 outline-none"
                style={{
                  left: textEdit.x * zoom,
                  top: textEdit.y * zoom,
                  minWidth: 120,
                  width: Math.max(160, Math.max(...textEdit.value.split("\n").map((l) => l.length), 4) * tool.textSize * zoom * 0.95 + 16),
                  fontSize: (textEdit.replace && textEdit.replace.t === "text" ? textEdit.replace.size : tool.textSize) * zoom,
                  lineHeight: 1.3,
                  color: tool.color,
                  fontWeight: 500,
                  userSelect: "text",
                  WebkitUserSelect: "text",
                }}
              />
            ) : null}
            {selected?.key === it.key && tool?.kind === "select" ? <div onPointerDown={(e) => e.stopPropagation()} className="absolute z-30 flex items-center gap-1 rounded-lg border border-[#AAA] bg-white p-1 shadow-md" style={{ left: Math.max(0, selected.it.at[0] * zoom), top: Math.max(0, selected.it.at[1] * zoom - 42) }}>
              <button type="button" aria-label="스티커 작게" onClick={() => editSticker("shrink")} className="px-2">−</button>
              <button type="button" aria-label="스티커 크게" onClick={() => editSticker("grow")} className="px-2">+</button>
              <button type="button" aria-label="스티커 회전" onClick={() => editSticker("rotate")} className="px-2">회전</button>
              <button type="button" aria-label="스티커 복제" onClick={() => editSticker("duplicate")} className="px-2">복제</button>
              <input type="color" aria-label="스티커 색상" value={selected.it.c} onChange={(e) => editSticker("color", e.target.value)} className="h-6 w-7" />
              <button type="button" aria-label="스티커 삭제" onClick={() => editSticker("delete")} className="px-2 text-[#D52B32]">삭제</button>
            </div> : null}
          </PageView>
        ))}
      </div>
    </div>
  );
});

function buildItem(L: Live, tool: Tool, preview: boolean): InkItem | null {
  const [x0, y0] = L.start;
  const [x1, y1] = L.last;
  const id = newId();
  if (L.kind === "pen" && L.straight) return { id, t: "line", c: tool.color, w: tool.width, a: L.start, b: L.last };
  if (L.kind === "pen" && L.correctedShape) {
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i < L.pts.length; i += 3) { xs.push(L.pts[i]); ys.push(L.pts[i + 1]); }
    const x = Math.min(...xs), y = Math.min(...ys);
    return { id, t: L.correctedShape, c: tool.color, w: tool.width, box: [x, y, Math.max(...xs) - x, Math.max(...ys) - y] };
  }
  if (L.kind === "pen") return { id, t: "pen", c: tool.color, w: tool.width, pts: preview ? L.pts : simplify(L.pts) };
  if (L.kind === "hl") return { id, t: "hl", c: tool.hlColor, w: tool.hlWidth, pts: preview ? L.pts : simplify(L.pts, 0.8) };
  const tiny = Math.hypot(x1 - x0, y1 - y0) < 2;
  if (!preview && tiny) return null;
  const r = (v: number) => Math.round(v * 10) / 10;
  if (L.kind === "line" || L.kind === "arrow") return { id, t: L.kind, c: tool.color, w: tool.width, a: [r(x0), r(y0)], b: [r(x1), r(y1)] };
  if (L.kind === "rect" || L.kind === "circle") return { id, t: L.kind, c: tool.color, w: tool.width, box: [r(Math.min(x0, x1)), r(Math.min(y0, y1)), r(Math.abs(x1 - x0)), r(Math.abs(y1 - y0))] };
  return null;
}

// ---------------------------------------------------------------- one page

const PageView = memo(PageViewInner, samePage);

function PageViewInner({
  item,
  index,
  size,
  zoom,
  base,
  ink,
  hidden,
  mark,
  registerEl,
  registerLive,
  registerPainter,
  scroller,
  children,
}: {
  item: LayoutItem;
  index: number;
  size: PageSize;
  zoom: number;
  base: Base;
  ink: Ink | undefined;
  hidden: Set<string> | null;
  mark?: string;
  registerEl: (el: HTMLDivElement | null) => void;
  registerLive: (c: HTMLCanvasElement | null) => void;
  registerPainter: (fn: ((it: InkItem) => void) | null) => void;
  scroller: React.RefObject<HTMLDivElement | null>;
  children?: React.ReactNode;
}) {
  const wrap = useRef<HTMLDivElement | null>(null);
  const bgRef = useRef<HTMLCanvasElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const liveRef = useRef<HTMLCanvasElement | null>(null);
  const [near, setNear] = useState(index < 2);
  const [bgZoom, setBgZoom] = useState<number | null>(null);
  const W = size.w * zoom, H = size.h * zoom;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => es.forEach((en) => setNear(en.isIntersecting)), {
      root: scroller.current,
      rootMargin: "120% 0px 120% 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [scroller]);

  // 원본 레이어: zoom이 멈춘 뒤 다시 그려요 (그동안은 이전 그림이 늘어나 보임)
  useEffect(() => {
    if (!near) return;
    const cancel = { cancelled: false };
    const t = setTimeout(async () => {
      const c = bgRef.current;
      if (!c) return;
      const k = canvasScale(size, zoom);
      const off = document.createElement("canvas");
      off.width = Math.ceil(size.w * k);
      off.height = Math.ceil(size.h * k);
      const ctx = off.getContext("2d")!;
      ctx.setTransform(k, 0, 0, k, 0, 0);
      await paintBase(ctx, base, item, size, k, cancel);
      if (cancel.cancelled) return;
      c.width = off.width;
      c.height = off.height;
      c.getContext("2d")!.drawImage(off, 0, 0);
      setBgZoom(zoom);
    }, bgZoom === null ? 0 : 140);
    return () => {
      cancel.cancelled = true;
      clearTimeout(t);
    };
  }, [near, zoom, base, item.key, item.src, item.n, item.bg, size.w, size.h]);

  // 필기 레이어. Only strokes that are new since the last paint are drawn; a full redraw happens only when
  // something was removed (지우개, 실행 취소, 이동), the zoom changed or the canvas was recreated.
  const painted = useRef<{ ids: Set<string>; k: number; canvas: HTMLCanvasElement | null; hiddenKey: string }>({ ids: new Set(), k: 0, canvas: null, hiddenKey: "" });

  const paintOne = useCallback((ctx: CanvasRenderingContext2D, it: InkItem) => {
    if (it.t === "hl") {
      // 형광펜은 글씨 아래: drawInk와 같은 순서가 되도록 기존 그림 뒤에 칠해요
      ctx.save();
      ctx.globalCompositeOperation = "destination-over";
      drawItem(ctx, it);
      ctx.restore();
    } else drawItem(ctx, it);
  }, []);

  useEffect(() => {
    if (!near) return;
    const c = inkRef.current;
    const l = liveRef.current;
    if (!c || !l) return;
    const k = canvasScale(size, zoom);
    const w = Math.ceil(size.w * k), h = Math.ceil(size.h * k);
    let resized = false;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
      resized = true;
    }
    if (l.width !== w || l.height !== h) {
      l.width = w;
      l.height = h;
    }
    l.dataset.k = String(k);
    const ctx = c.getContext("2d")!;
    const items = ink?.items ?? [];
    const visible = hidden ? items.filter((x) => !hidden.has(x.id)) : items;
    const hiddenKey = hidden ? Array.from(hidden).sort().join(",") : "";
    const P = painted.current;
    const sameBase = !resized && P.canvas === c && P.k === k && P.hiddenKey === hiddenKey;
    if (sameBase) {
      const ids = new Set(visible.map((x) => x.id));
      let removed = false;
      P.ids.forEach((id) => {
        if (!ids.has(id)) removed = true;
      });
      if (!removed) {
        ctx.setTransform(k, 0, 0, k, 0, 0);
        for (const it of visible) if (!P.ids.has(it.id)) paintOne(ctx, it);
        P.ids = ids;
        return;
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawInk(ctx, { items: visible });
    painted.current = { ids: new Set(visible.map((x) => x.id)), k, canvas: c, hiddenKey };
  }, [near, ink, hidden, zoom, size, paintOne]);

  // pen-up: the board paints the finished stroke here immediately; the effect above then skips it
  useEffect(() => {
    registerPainter((it: InkItem) => {
      const c = inkRef.current;
      const P = painted.current;
      if (!c || P.canvas !== c || !P.k) return;
      const ctx = c.getContext("2d")!;
      ctx.setTransform(P.k, 0, 0, P.k, 0, 0);
      paintOne(ctx, it);
      P.ids.add(it.id);
    });
    return () => registerPainter(null);
  }, [paintOne]);

  return (
    <div
      ref={(el) => {
        wrap.current = el;
        registerEl(el);
      }}
      data-page-key={item.key}
      className="relative shrink-0 bg-white shadow-[0_1px_3px_rgba(0,0,0,.18)]"
      style={{ width: W, height: H }}
    >
      {near ? (
        <>
          <canvas ref={bgRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />
          <canvas ref={inkRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />
          <canvas
            ref={(c) => {
              liveRef.current = c;
              registerLive(c);
            }}
            className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true"
          />
        </>
      ) : null}
      {mark ? (
        <span className="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-1 rounded-md bg-white/85 px-1 text-[13px] font-semibold text-[#D63A1E]">
          <HandBox state="attention" size={18} />
          {mark}
        </span>
      ) : null}
      {item.src === "space" ? (
        <span className="pointer-events-none absolute left-2 top-1 text-[11px] text-[#9A9A9A]">풀이 공간</span>
      ) : null}
      {children}
    </div>
  );
}

/** Re-render a page only when what it shows changed (callbacks are registration-only, read on mount). */
function samePage(a: Parameters<typeof PageViewInner>[0], b: Parameters<typeof PageViewInner>[0]): boolean {
  return (
    a.item === b.item &&
    a.index === b.index &&
    a.size === b.size &&
    a.zoom === b.zoom &&
    a.base === b.base &&
    a.ink === b.ink &&
    a.hidden === b.hidden &&
    a.mark === b.mark &&
    a.children == null &&
    b.children == null
  );
}
