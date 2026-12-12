/**
 * PDF 처리 — all in the browser (the server stores bytes, it never opens a PDF).
 * - pdf.js (legacy build, iPad Safari 친화) renders pages and thumbnails.
 * - pdf-lib builds: 사진 → PDF, 여러 자료 → 하나의 PDF, 필기 포함 PDF.
 * The ink overlay in an exported PDF is painted by the same drawInk() as the screen, so it matches exactly.
 */
import type { LayoutItem, Ink } from "./api";
import { A4, drawBackground, drawInk, imagePageSize, pageSizes, visibleLayout, type BaseInfo, type PageSize } from "./ink";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
export type PdfDoc = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;

let pdfjsP: Promise<PdfJs> | null = null;
export function pdfjs(): Promise<PdfJs> {
  if (!pdfjsP) {
    pdfjsP = import("pdfjs-dist/legacy/build/pdf.mjs").then((m) => {
      const configured = process.env.NEXT_PUBLIC_CLASS_ASSET_BASE?.replace(/\/$/, "");
      const local = typeof window !== "undefined" && /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);
      m.GlobalWorkerOptions.workerSrc = `${configured ?? (local ? "" : "/v2-assets")}/pdfjs/pdf.worker.min.mjs`;
      return m;
    });
  }
  return pdfjsP;
}

export type Base =
  | { kind: "pdf"; doc: PdfDoc; bytes: ArrayBuffer; sizes: PageSize[] }
  | { kind: "image"; img: ImageBitmap | HTMLImageElement; bytes: ArrayBuffer; type: string; size: PageSize; px: { w: number; h: number } }
  | { kind: "none" };

export function baseInfo(b: Base): BaseInfo {
  if (b.kind === "pdf") return { kind: "pdf", sizes: b.sizes };
  if (b.kind === "image") return { kind: "image", size: b.size };
  return { kind: "none" };
}

async function decodeImage(bytes: ArrayBuffer, type: string): Promise<ImageBitmap | HTMLImageElement> {
  const blob = new Blob([bytes], { type });
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
}

const imgW = (i: ImageBitmap | HTMLImageElement) => ("naturalWidth" in i ? i.naturalWidth : i.width);
const imgH = (i: ImageBitmap | HTMLImageElement) => ("naturalHeight" in i ? i.naturalHeight : i.height);

export async function loadBase(bytes: ArrayBuffer, type: string): Promise<Base> {
  if (type.startsWith("image/")) {
    const img = await decodeImage(bytes, type);
    const px = { w: imgW(img), h: imgH(img) };
    return { kind: "image", img, bytes, type, size: imagePageSize(px), px };
  }
  const lib = await pdfjs();
  // pdf.js takes ownership of the buffer it is given; keep our own copy for export
  const doc = await lib.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;
  const sizes: PageSize[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const v = p.getViewport({ scale: 1 });
    sizes.push({ w: v.width, h: v.height });
  }
  return { kind: "pdf", doc, bytes, sizes };
}

export function pageCountOf(b: Base): number {
  return b.kind === "pdf" ? b.sizes.length : b.kind === "image" ? 1 : 0;
}

/** Paint the page background (PDF page / photo / paper) into ctx, already scaled to page units. */
export async function paintBase(ctx: CanvasRenderingContext2D, base: Base, item: LayoutItem, size: PageSize, scale: number, cancel?: { cancelled: boolean }) {
  if (item.src !== "base") {
    drawBackground(ctx, size, item.bg, item.src === "space");
    return;
  }
  if (base.kind === "image") {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.drawImage(base.img, 0, 0, size.w, size.h);
    return;
  }
  if (base.kind !== "pdf") {
    drawBackground(ctx, size, "plain");
    return;
  }
  const page = await base.doc.getPage(item.n ?? 1);
  if (cancel?.cancelled) return;
  const viewport = page.getViewport({ scale });
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const task = page.render({ canvasContext: ctx, viewport, canvas: ctx.canvas as HTMLCanvasElement });
  try {
    await task.promise;
  } catch {
    /* cancelled or failed render: leave white */
  }
  ctx.restore();
}

// ---------------------------------------------------------------- 사진 → PDF

export type PhotoInput = { bytes: ArrayBuffer; type: string; rotate: 0 | 90 | 180 | 270 };

/** 여러 장의 사진을 PDF 하나로. 회전 정보(EXIF)를 반영하고 긴 변 2000px JPEG로 줄여요. */
export async function photosToPdf(photos: PhotoInput[]): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  for (const ph of photos) {
    const img = await decodeImage(ph.bytes, ph.type);
    const w0 = imgW(img), h0 = imgH(img);
    const k = Math.min(1, 2000 / Math.max(w0, h0));
    const w = Math.round(w0 * k), h = Math.round(h0 * k);
    const rot = ph.rotate % 360;
    const cw = rot === 90 || rot === 270 ? h : w;
    const ch = rot === 90 || rot === 270 ? w : h;
    const c = document.createElement("canvas");
    c.width = cw;
    c.height = ch;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, cw, ch);
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("사진을 바꾸지 못했어요."))), "image/jpeg", 0.85));
    const jpg = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    const size = imagePageSize({ w: cw, h: ch });
    const page = out.addPage([size.w, size.h]);
    page.drawImage(jpg, { x: 0, y: 0, width: size.w, height: size.h });
  }
  return out.save();
}

// ---------------------------------------------------------------- 여러 자료 → PDF 하나

export type MergeInput = { bytes: ArrayBuffer; type: string };

export async function mergeToPdf(inputs: MergeInput[]): Promise<Uint8Array> {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  for (const it of inputs) {
    if (it.type.startsWith("image/")) {
      const one = await photosToPdf([{ bytes: it.bytes, type: it.type, rotate: 0 }]);
      const src = await PDFDocument.load(one);
      (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
    } else {
      const src = await PDFDocument.load(it.bytes, { ignoreEncryption: true });
      (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
    }
  }
  return out.save();
}

// ---------------------------------------------------------------- 필기 포함 PDF

const INK_SCALE = 2.5; // overlay resolution: 2.5 px per point (≈180 dpi)

async function inkPng(ink: Ink | undefined, size: PageSize, bg?: { item: LayoutItem }): Promise<Uint8Array | null> {
  if (!bg && (!ink || !ink.items.length)) return null;
  const c = document.createElement("canvas");
  const k = Math.min(INK_SCALE, 4000 / Math.max(size.w, size.h));
  c.width = Math.ceil(size.w * k);
  c.height = Math.ceil(size.h * k);
  const ctx = c.getContext("2d")!;
  ctx.scale(k, k);
  if (bg) drawBackground(ctx, size, bg.item.bg, bg.item.src === "space");
  drawInk(ctx, ink);
  const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("필기를 그리지 못했어요."))), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Original pages stay the original (vector text stays sharp, nothing re-encoded); 필기 goes on top as a
 * transparent layer placed with the page's rotation and crop box, so it lines up with what was on screen.
 */
export async function exportBoardPdf(base: Base, layout: LayoutItem[], pages: Record<string, Ink | undefined>): Promise<Uint8Array> {
  if (typeof document !== "undefined") await document.fonts.ready;
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject } = await import("pdf-lib");
  const out = await PDFDocument.create();
  const src = base.kind === "pdf" ? await PDFDocument.load(base.bytes, { ignoreEncryption: true }) : null;
  const vis = visibleLayout(layout);
  const sizes = pageSizes(vis, baseInfo(base));
  let photo: Awaited<ReturnType<typeof out.embedJpg>> | null = null;
  for (let i = 0; i < vis.length; i++) {
    const it = vis[i];
    const size = sizes[i];
    const ink = pages[it.key];
    if (it.src === "base" && src) {
      const [p] = await out.copyPages(src, [(it.n ?? 1) - 1]);
      out.addPage(p);
      const png = await inkPng(ink, size);
      if (!png) continue;
      const img = await out.embedPng(png);
      const rot = ((p.getRotation().angle % 360) + 360) % 360;
      const box = p.getCropBox();
      const W = size.w, H = size.h; // viewport (rotated) size
      // unit square (s,t) → display (x' = sW, y' = (1-t)H) → PDF user space for each rotation
      const m: Record<number, [number, number, number, number, number, number]> = {
        0: [W, 0, 0, H, 0, 0],
        90: [0, W, -H, 0, H, 0],
        180: [-W, 0, 0, -H, W, H],
        270: [0, -W, H, 0, 0, W],
      };
      const [a, b, c, d, e, f] = m[rot] ?? m[0];
      const name = p.node.newXObject("AimonInk", img.ref);
      p.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e + box.x, f + box.y), drawObject(name), popGraphicsState());
    } else if (it.src === "base" && base.kind === "image") {
      const page = out.addPage([size.w, size.h]);
      if (!photo) {
        const c = document.createElement("canvas");
        c.width = base.px.w;
        c.height = base.px.h;
        c.getContext("2d")!.drawImage(base.img, 0, 0);
        const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("사진을 넣지 못했어요."))), "image/jpeg", 0.9));
        photo = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
      }
      page.drawImage(photo, { x: 0, y: 0, width: size.w, height: size.h });
      const png = await inkPng(ink, size);
      if (png) page.drawImage(await out.embedPng(png), { x: 0, y: 0, width: size.w, height: size.h });
    } else {
      const page = out.addPage([size.w, size.h]);
      const png = await inkPng(ink, size, { item: it });
      if (png) page.drawImage(await out.embedPng(png), { x: 0, y: 0, width: size.w, height: size.h });
    }
  }
  if (!vis.length) out.addPage([A4.w, A4.h]);
  return out.save();
}

export function downloadBytes(bytes: Uint8Array, name: string) {
  const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName(name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function safeName(name: string): string {
  const n = name.replace(/[\\/:*?"<>|#&']/g, " ").replace(/\s+/g, " ").trim() || "AIMON";
  return n.toLowerCase().endsWith(".pdf") ? n : `${n}.pdf`;
}
