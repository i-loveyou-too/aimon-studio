/**
 * 필기 데이터와 그리기. Coordinates are page units (PDF points at zoom 1, top-left origin), so a stroke stays
 * exactly where it was drawn at any zoom or screen size. The same draw code paints the screen, the thumbnails,
 * the student viewer and the exported PDF, so all four look the same.
 */
import type { Bg, Ink, InkItem, LayoutItem } from "./api";
import { HAND_BOX_PATH, HAND_STAR_PATH } from "@/components/v2/hand";

export const A4 = { w: 595.28, h: 841.89 };

export const PEN_COLORS = ["#171717", "#D52B32", "#2448C5", "#253B59", "#008F83", "#702D43", "#8246B5", "#D94C89"];
export const HL_COLORS = ["#FFE14D", "#A7E8A3", "#FF9BC8", "#A9C9FF", "#D7B7FF", "#FFBC82"];
// PDF page units are points: 1 mm = 2.83465 pt.
export const PEN_WIDTHS = [0.28, 0.38, 0.5, 0.7, 1].map((mm) => Math.round(mm * 2.83465 * 100) / 100);
export const HL_WIDTHS = [10, 16, 24];
export const ERASER_RADIUS = 9;

export type PageSize = { w: number; h: number };

export function newId(): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return r.slice(0, 16);
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Ramer–Douglas–Peucker on [x,y,p] triples. Keeps the first and last point. */
export function simplify(pts: number[], tolerance = 0.25): number[] {
  const n = pts.length / 3;
  if (n <= 2) return pts.map(round1);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = pts[a * 3], ay = pts[a * 3 + 1], bx = pts[b * 3], by = pts[b * 3 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let best = -1, bestD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i * 3] - dx * pts[i * 3 + 1] + bx * ay - by * ax) / len;
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best > 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(round1(pts[i * 3]), round1(pts[i * 3 + 1]), Math.round(pts[i * 3 + 2] * 100) / 100);
  return out;
}

function hexAlpha(c: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(c);
  if (!m) return c;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

/** Draw one item. ctx must already be scaled so that 1 unit = 1 page point. */
export function drawItem(ctx: CanvasRenderingContext2D, it: InkItem) {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (it.t === "pen" || it.t === "hl") {
    const p = it.pts;
    if (it.t === "hl") {
      ctx.strokeStyle = hexAlpha(it.c, 0.38);
      ctx.lineCap = "butt";
      ctx.lineWidth = it.w;
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      for (let i = 3; i < p.length; i += 3) ctx.lineTo(p[i], p[i + 1]);
      if (p.length === 3) ctx.lineTo(p[0] + 0.01, p[1]);
      ctx.stroke();
    } else {
      ctx.strokeStyle = it.c;
      ctx.fillStyle = it.c;
      if (p.length <= 3) {
        ctx.beginPath();
        ctx.arc(p[0], p[1], it.w / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Same curve as the live preview (penPiece): quadratic curves through the midpoints, so the
        // stroke does not change shape when the pen lifts. Flat pressure → one path (fast); varying → piece by piece.
        const flat = p.every((_, i) => i % 3 !== 2 || Math.abs(p[i] - p[2]) < 0.05);
        if (flat) {
          ctx.lineWidth = it.w * pw(p[2]);
          ctx.beginPath();
          ctx.moveTo(p[0], p[1]);
          for (let i = 3; i < p.length - 3; i += 3) {
            const mx = (p[i] + p[i + 3]) / 2, my = (p[i + 1] + p[i + 4]) / 2;
            ctx.quadraticCurveTo(p[i], p[i + 1], mx, my);
          }
          ctx.lineTo(p[p.length - 3], p[p.length - 2]);
          ctx.stroke();
        } else {
          const n = p.length / 3;
          for (let k = 0; k < n; k++) penPiece(ctx, p, k, n, it.w);
        }
      }
    }
  } else if (it.t === "line" || it.t === "arrow") {
    ctx.strokeStyle = it.c;
    ctx.lineWidth = it.w;
    ctx.beginPath();
    ctx.moveTo(it.a[0], it.a[1]);
    ctx.lineTo(it.b[0], it.b[1]);
    ctx.stroke();
    if (it.t === "arrow") {
      const ang = Math.atan2(it.b[1] - it.a[1], it.b[0] - it.a[0]);
      const L = 6 + it.w * 2.5;
      ctx.beginPath();
      ctx.moveTo(it.b[0], it.b[1]);
      ctx.lineTo(it.b[0] - L * Math.cos(ang - 0.45), it.b[1] - L * Math.sin(ang - 0.45));
      ctx.moveTo(it.b[0], it.b[1]);
      ctx.lineTo(it.b[0] - L * Math.cos(ang + 0.45), it.b[1] - L * Math.sin(ang + 0.45));
      ctx.stroke();
    }
  } else if (it.t === "rect" || it.t === "circle" || it.t === "triangle") {
    ctx.strokeStyle = it.c;
    ctx.lineWidth = it.w;
    const [x, y, w, h] = it.box;
    ctx.beginPath();
    if (it.t === "rect") ctx.rect(x, y, w, h);
    else if (it.t === "triangle") { ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h); ctx.closePath(); }
    else ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (it.t === "text") {
    ctx.fillStyle = it.c;
    ctx.font = `500 ${it.size}px Pretendard, "IBM Plex Sans KR", "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif`;
    ctx.textBaseline = "top";
    it.text.split("\n").forEach((line, i) => ctx.fillText(line, it.at[0], it.at[1] + i * it.size * 1.3));
  } else if (it.t === "sticker") {
    drawSticker(ctx, it);
  }
  ctx.restore();
}

function drawSticker(ctx: CanvasRenderingContext2D, it: Extract<InkItem, { t: "sticker" }>) {
  const s = it.size;
  ctx.translate(it.at[0], it.at[1]);
  ctx.rotate(it.rot);
  ctx.save();
  ctx.scale(s / 32, s / 32);
  ctx.strokeStyle = it.c;
  ctx.fillStyle = "transparent";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const path = (d: string) => ctx.stroke(new Path2D(d));
  if (it.motif === "star") { ctx.fillStyle = "#FFE27A"; ctx.fill(new Path2D(HAND_STAR_PATH)); ctx.stroke(new Path2D(HAND_STAR_PATH)); }
  else if (it.motif === "box") { path(HAND_BOX_PATH); path("M9 16l5 5 10-12"); }
  else if (it.motif === "circle") path("M17 4C8 3 4 11 5 18c1 8 8 12 15 9 7-3 9-11 5-18-2-4-6-6-11-4");
  else if (it.motif === "x") path("M7 7l18 19M25 6L7 27");
  else if (it.motif === "slash") path("M8 27L25 5");
  else if (it.motif === "arrow") path("M4 20c7-2 15-4 23-4m-8-7 8 7-8 7");
  else if (it.motif === "retry") path("M24 11C18 3 7 7 6 16c-1 8 7 13 14 10m-1-19 6 4-6 3");
  else if (it.motif === "pencil") path("M7 24l3-8L23 4l5 5-13 13-8 2zm3-8 5 6");
  else if (it.motif === "note") path("M7 4l17 1 1 23-18-1zM11 11h10M11 16h9M11 21h7");
  else if (it.motif === "book") path("M3 7c5-2 9-1 13 2 4-3 9-4 13-2v19c-5-2-9-1-13 2-4-3-8-4-13-2zM16 9v19");
  else if (it.motif === "glass") path("M18 5c-7-2-12 3-12 10s6 11 12 9c7-2 9-9 5-15m-1 14 7 7");
  else if (it.motif === "calc") path("M8 3l16 1 1 24-18-1zM11 9h10M11 15h2m5 0h2m-9 5h2m5 0h2m-9 5h2m5 0h2");
  else if (it.motif === "heart") path("M16 27C10 23 3 16 4 10c1-7 9-8 12-2 3-6 11-5 12 2 1 6-6 13-12 17zM11 16h1m8 0h1m-9 4c3 2 6 2 9 0");
  else if (it.motif === "paper") path("M7 4l15 1 4 5v18L7 27zM22 5v6h4M11 14h11M11 19h11M11 24h7");
  else if (it.motif === "graph") path("M4 4v23h24M6 24c5-1 7-11 12-13 4-3 7 0 10-6");
  else if (it.motif === "point") path("M4 25c5-14 9-18 24-20M16 14a3 3 0 1 0 6 0 3 3 0 1 0-6 0");
  else if (it.motif === "ratio") path("M5 23l8-15m7 15 8-15M5 25h23M12 8h9");
  else if (it.motif === "sign") path("M8 11h16M16 4v14M8 25h16");
  else if (it.motif === "area") path("M4 26h24M7 24c5-15 11-20 20-18M8 24h18V10");
  else if (it.motif === "branch") path("M4 16h9m0 0 8-9m-8 9 8 9m0-18h7m-7 18h7");
  else path("M7 16h18");
  ctx.restore();
  ctx.fillStyle = it.c;
  ctx.font = `700 ${s * 0.8}px Cafe24Ssurround, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText(it.text, s * 1.1, s * 0.52);
}

/**
 * One piece of a pen stroke, around point k of n (points are [x, y, pressure] triples):
 *  k = 0       start: p0 → mid(p0, p1)
 *  0 < k < n-1 curve: mid(p[k-1], p[k]) → mid(p[k], p[k+1]) with p[k] as the control point
 *  k = n-1     end:   mid(p[n-2], p[n-1]) → p[n-1]
 * Each piece only needs its neighbours, so the live preview can draw pieces as points arrive and never
 * redraw the stroke from the start; the finished stroke is drawn with the very same pieces.
 */
export function penPiece(ctx: CanvasRenderingContext2D, p: number[], k: number, n: number, w: number) {
  if (n < 2) return;
  const x = (i: number) => p[i * 3], y = (i: number) => p[i * 3 + 1];
  ctx.lineWidth = w * pw(p[k * 3 + 2]);
  ctx.beginPath();
  if (k === 0) {
    ctx.moveTo(x(0), y(0));
    ctx.lineTo((x(0) + x(1)) / 2, (y(0) + y(1)) / 2);
  } else if (k === n - 1) {
    ctx.moveTo((x(n - 2) + x(n - 1)) / 2, (y(n - 2) + y(n - 1)) / 2);
    ctx.lineTo(x(n - 1), y(n - 1));
  } else {
    ctx.moveTo((x(k - 1) + x(k)) / 2, (y(k - 1) + y(k)) / 2);
    ctx.quadraticCurveTo(x(k), y(k), (x(k) + x(k + 1)) / 2, (y(k) + y(k + 1)) / 2);
  }
  ctx.stroke();
}

/** Start drawing a pen stroke piece by piece (caller sets strokeStyle; round caps hide the joins). */
export function penStyle(ctx: CanvasRenderingContext2D, color: string) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
}

/** Pencil pressure jitters from sample to sample; a light moving average keeps the line width calm. */
export function smoothPressure(prev: number, next: number): number {
  return Math.round((prev * 0.6 + next * 0.4) * 100) / 100;
}

function pw(pressure: number): number {
  // pressure 0.5 (mouse, finger) = given width; pen 0..1 → 0.55x..1.45x
  return 0.55 + Math.min(1, Math.max(0, pressure)) * 0.9;
}

export function drawInk(ctx: CanvasRenderingContext2D, ink: Ink | undefined) {
  if (!ink) return;
  // highlighter under pen, like real paper
  for (const it of ink.items) if (it.t === "hl") drawItem(ctx, it);
  for (const it of ink.items) if (it.t !== "hl") drawItem(ctx, it);
}

export function drawBackground(ctx: CanvasRenderingContext2D, size: PageSize, bg: Bg | undefined, space = false) {
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size.w, size.h);
  if (bg === "grid" || bg === "lines") {
    ctx.strokeStyle = bg === "grid" ? "#E7E3D6" : "#E1E6EF";
    ctx.lineWidth = 0.6;
    const step = bg === "grid" ? 14.17 : 24;
    ctx.beginPath();
    for (let y = step; y < size.h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(size.w, y);
    }
    if (bg === "grid")
      for (let x = step; x < size.w; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, size.h);
      }
    ctx.stroke();
  }
  if (space) {
    ctx.strokeStyle = "#C9C9C9";
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(0, 0.5);
    ctx.lineTo(size.w, 0.5);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------- geometry

export function bounds(it: InkItem): [number, number, number, number] {
  if (it.t === "pen" || it.t === "hl") {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < it.pts.length; i += 3) {
      x0 = Math.min(x0, it.pts[i]);
      x1 = Math.max(x1, it.pts[i]);
      y0 = Math.min(y0, it.pts[i + 1]);
      y1 = Math.max(y1, it.pts[i + 1]);
    }
    const pad = it.w;
    return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  }
  if (it.t === "line" || it.t === "arrow") return [Math.min(it.a[0], it.b[0]) - it.w, Math.min(it.a[1], it.b[1]) - it.w, Math.max(it.a[0], it.b[0]) + it.w, Math.max(it.a[1], it.b[1]) + it.w];
  if (it.t === "rect" || it.t === "circle" || it.t === "triangle") {
    const [x, y, w, h] = it.box;
    return [Math.min(x, x + w) - it.w, Math.min(y, y + h) - it.w, Math.max(x, x + w) + it.w, Math.max(y, y + h) + it.w];
  }
  if (it.t === "sticker") {
    const w = it.size * (1.3 + it.text.length * 0.85), h = it.size * 1.2;
    const corners: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]];
    const xx = corners.map(([x, y]) => it.at[0] + x * Math.cos(it.rot) - y * Math.sin(it.rot));
    const yy = corners.map(([x, y]) => it.at[1] + x * Math.sin(it.rot) + y * Math.cos(it.rot));
    return [Math.min(...xx), Math.min(...yy), Math.max(...xx), Math.max(...yy)];
  }
  if (it.t !== "text") return [0, 0, 0, 0];
  const lines = it.text.split("\n");
  const w = Math.max(...lines.map((l) => l.length)) * it.size * 0.95;
  return [it.at[0], it.at[1], it.at[0] + w, it.at[1] + lines.length * it.size * 1.3];
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 획 지우개: does a circle of radius r at (x,y) touch this item? */
export function hits(it: InkItem, x: number, y: number, r: number): boolean {
  const [x0, y0, x1, y1] = bounds(it);
  if (x < x0 - r || x > x1 + r || y < y0 - r || y > y1 + r) return false;
  if (it.t === "pen" || it.t === "hl") {
    const p = it.pts;
    const tol = r + it.w / 2;
    if (p.length === 3) return Math.hypot(p[0] - x, p[1] - y) <= tol;
    for (let i = 3; i < p.length; i += 3) if (segDist(x, y, p[i - 3], p[i - 2], p[i], p[i + 1]) <= tol) return true;
    return false;
  }
  if (it.t === "line" || it.t === "arrow") return segDist(x, y, it.a[0], it.a[1], it.b[0], it.b[1]) <= r + it.w / 2;
  if (it.t === "rect") {
    const [bx, by, bw, bh] = it.box;
    const c: [number, number][] = [[bx, by], [bx + bw, by], [bx + bw, by + bh], [bx, by + bh]];
    return c.some((a, i) => segDist(x, y, a[0], a[1], c[(i + 1) % 4][0], c[(i + 1) % 4][1]) <= r + it.w / 2);
  }
  if (it.t === "triangle") {
    const [bx, by, bw, bh] = it.box;
    const c: [number, number][] = [[bx + bw / 2, by], [bx + bw, by + bh], [bx, by + bh]];
    return c.some((a, i) => segDist(x, y, a[0], a[1], c[(i + 1) % 3][0], c[(i + 1) % 3][1]) <= r + it.w / 2);
  }
  if (it.t === "circle") {
    const [bx, by, bw, bh] = it.box;
    const rx = Math.abs(bw / 2) || 1, ry = Math.abs(bh / 2) || 1;
    const cx = bx + bw / 2, cy = by + bh / 2;
    const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
    return Math.abs(d - 1) * Math.min(rx, ry) <= r + it.w / 2;
  }
  return true; // text: inside its box
}

// ---------------------------------------------------------------- layout → page sizes

export type BaseInfo = { kind: "pdf"; sizes: PageSize[] } | { kind: "image"; size: PageSize } | { kind: "none" };

export function imagePageSize(px: { w: number; h: number }): PageSize {
  return { w: A4.w, h: (A4.w * px.h) / Math.max(1, px.w) };
}

export function visibleLayout(layout: LayoutItem[]): LayoutItem[] {
  return layout.filter((it) => !it.hidden);
}

/** Size of every page in page units. 풀이 공간 takes the width of the page above it. */
export function pageSizes(layout: LayoutItem[], base: BaseInfo): PageSize[] {
  const out: PageSize[] = [];
  let lastW = A4.w;
  for (const it of layout) {
    let s: PageSize;
    if (it.src === "base") {
      if (base.kind === "pdf") s = base.sizes[(it.n ?? 1) - 1] ?? A4;
      else if (base.kind === "image") s = base.size;
      else s = A4;
    } else if (it.src === "space") {
      const w = it.w ?? lastW;
      s = { w, h: Math.max(80, (it.h ?? 0.5) * A4.h * (w / A4.w)) };
    } else s = { ...A4 };
    out.push(s);
    lastW = s.w;
  }
  return out;
}

export function emptyInk(): Ink {
  return { v: 1, items: [] };
}
