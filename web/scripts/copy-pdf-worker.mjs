// AIMON 2.2 CLASS: pdf.js renders PDFs in a web worker. Copy the worker that matches the installed
// pdfjs-dist into public/ so it is served from our own origin (no CDN). Runs before dev and build.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const src = join(dirname(require.resolve("pdfjs-dist/package.json")), "legacy/build/pdf.worker.min.mjs");
const dest = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "pdfjs", "pdf.worker.min.mjs");
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(src, dest);
