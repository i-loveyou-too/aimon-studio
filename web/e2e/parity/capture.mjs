// Side-by-side capture: legacy AIMON (:3100) vs STUDIO-hosted AIMON (:3000). Writes PNGs + results.json.
import { createRequire } from "node:module";
import fs from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");
const OUT = process.env.OUT || "/tmp/cap/out";
fs.mkdirSync(OUT, { recursive: true });
const ID = {
  legacy: { st: 1, lesson: 1, attempt: 2, exam: 2, mockassign: 7, session: 1, board: 1, version: 1, cst: 6 },
  studio: { st: 333, lesson: 395, attempt: 504, exam: 407, mockassign: 508, session: 540, board: 542, version: 545, cst: 514 },
};
const STUDENT = [["home", "/v2"], ["assignments", "/v2/assignments"], ["me", "/v2/me"], ["reports", "/v2/reports"],
  ["library", "/v2/library"], ["lesson", "/v2/lesson/{lesson}"], ["lesson-report", "/v2/lesson-reports/{lesson}"], ["mock", "/v2/mock/{mockassign}"]];
const TEACHER = [["t-home", "/v2/teacher"], ["t-students", "/v2/teacher/students"], ["t-student", "/v2/teacher/students/{st}"],
  ["t-assignments", "/v2/teacher/assignments"], ["t-lessons", "/v2/teacher/lessons"], ["t-reports", "/v2/teacher/reports"],
  ["t-exam-dates", "/v2/teacher/exam-dates"], ["t-mock", "/v2/teacher/mock"], ["t-mock-exams", "/v2/teacher/mock/exams"],
  ["t-mock-exam", "/v2/teacher/mock/exams/{exam}"], ["t-mock-attempt", "/v2/teacher/mock/{attempt}"],
  ["t-textbooks", "/v2/teacher/textbooks"], ["t-board", "/v2/teacher/boards/{board}"], ["t-class", "/v2/class/{session}"],
  ["t-student-class", "/v2/teacher/students/{cst}"]];
const WIDTHS = (process.env.WIDTHS || "390,768,1440").split(",").map(Number);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const fill = (p, side) => p.replace(/\{(\w+)\}/g, (_, k) => ID[side][k]);
const b = await chromium.launch();
const results = [];
async function session(side, who) {
  const base = side === "legacy" ? "http://localhost:3100" : "http://localhost:3000";
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route(/jsdelivr\.net/, (r) => r.abort());  // fonts CDN is blocked in this sandbox: same for both sides
  const p = await ctx.newPage();
  if (who === "student") {
    if (side === "studio") { await p.goto(`${base}/aimon/aimon-demo`); await p.waitForURL(/v2\/login/); }
    else await p.goto(`${base}/v2/login`);
    await p.fill("input", "01011112222"); await p.keyboard.press("Enter");
  } else {
    if (side === "studio") { await p.goto(`${base}/aimon/aimon-demo?as=teacher`); await p.waitForURL(/teacher\/login/); }
    else await p.goto(`${base}/v2/teacher/login`);
    const ins = p.locator("input");
    await ins.nth(0).fill(side === "studio" ? "teacher@aimon.demo" : "testadmin");
    await ins.nth(1).fill(side === "studio" ? "password123" : "testadmin");
    await p.keyboard.press("Enter");
  }
  await p.waitForURL(/\/v2(\/teacher)?\/?$/, { timeout: 15000 });
  return { base, ctx, p };
}
for (const who of ["student", "teacher"]) {
  const S = { legacy: await session("legacy", who), studio: await session("studio", who) };
  for (const [name, path] of who === "student" ? STUDENT : TEACHER) {
    if (only && !only.test(name)) continue;
    for (const w of WIDTHS) {
      const row = { name, w, path };
      for (const side of ["legacy", "studio"]) {
        const { base, p } = S[side];
        const errs = [];
        const onResp = (r) => { if (r.status() >= 400 && r.url().includes("/v2/")) errs.push(`${r.status()} ${r.url().replace(base, "")}`); };
        p.on("response", onResp);
        await p.setViewportSize({ width: w, height: 900 });
        await p.goto(base + fill(path, side));
        await p.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
        await p.waitForTimeout(1200);
        await p.screenshot({ path: `${OUT}/${name}-${w}-${side}.png`, fullPage: true });
        row[side] = { url: p.url().replace(base, ""), errs, text: (await p.locator("body").innerText()).length };
        p.off("response", onResp);
      }
      results.push(row);
      console.log(name, w, JSON.stringify(row.legacy.errs), JSON.stringify(row.studio.errs), row.legacy.url, row.studio.url);
    }
  }
}
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 1));
await b.close();
