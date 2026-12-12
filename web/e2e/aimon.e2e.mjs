// The existing AIMON screens served by STUDIO (needs `python -m studio.aimon.demo` once, API :8000, web :3000).
// Student: open from the academy link → phone login → home → submit a homework file → 확인 대기.
// Teacher: STUDIO login → AIMON 화면 → start CLASS for 김수아's lesson → draw with the mouse on a blank board →
// autosave → reload: the stroke is still there → end → publish → the student sees it in 수업 자료실.
// Builder: the AIMON blocks render inside a STUDIO page.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const WS = process.env.WS || "aimon-demo";
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const ctx = async (w = 390, h = 844) => {
  const c = await browser.newContext({ viewport: { width: w, height: h } });
  await c.route(/jsdelivr\.net/, (r) => r.abort()); // font CDN is not reachable from the sandbox
  return c;
};
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

try {
  step("student: academy link → 2.x phone login → home");
  const s = await (await ctx()).newPage();
  await s.goto(`${BASE}/aimon/${WS}`);
  await s.waitForURL(/\/v2\/login/);
  await s.fill("input", "01011112222");
  await s.keyboard.press("Enter");
  await s.waitForURL(/\/v2\/?$/);
  await s.getByRole("heading", { name: /김수아님/ }).waitFor();
  await s.getByText("진행 중인 과제").waitFor();
  await s.screenshot({ path: `${shots}/aimon-student-home.png`, fullPage: true });

  step("student: submit a file to 수능특강 → 확인 대기");
  await s.goto(`${BASE}/v2/assignments`);
  const row = s.getByText("수능특강 수학Ⅱ 42–51쪽").first();
  await row.waitFor();
  await row.click();
  await s.waitForTimeout(800);
  const input = s.locator('input[type="file"]').first();
  await input.setInputFiles({ name: "풀이.pdf", mimeType: "application/pdf", buffer: pdf });
  await s.getByText(/확인을 기다리는 중|확인 대기|냈어요/).first().waitFor({ timeout: 15000 });
  await s.screenshot({ path: `${shots}/aimon-student-submitted.png`, fullPage: true });

  step("teacher: STUDIO login → channel page → AIMON 화면");
  const t = await (await ctx(1440, 900)).newPage();
  await t.goto(`${BASE}/login`);
  await t.getByLabel("이메일").fill("teacher@aimon.demo");
  await t.getByLabel("비밀번호").fill("password123");
  await t.getByRole("button", { name: /로그인/ }).click();
  await t.waitForURL(`${BASE}/`);
  await t.goto(`${BASE}/w/${WS}`);
  await t.getByText("AIMON 화면").waitFor();
  await t.locator(`a[href="/aimon/${WS}"]`).click();
  await t.waitForURL(/\/v2\/teacher/);
  await t.waitForTimeout(1500);
  await t.screenshot({ path: `${shots}/aimon-teacher-home.png` });

  step("teacher: CLASS — start, blank board, draw, autosave, reload");
  const api = (path, method = "GET", body) => t.evaluate(async ([path, method, body]) => {
    const r = await fetch(`/api${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const b = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(b)}`);
    return b;
  }, [path, method, body]);
  const students = (await api("/v2/admin/students")).students;
  const suah = students.find((x) => x.name === "김수아").id;
  const lessons = await api(`/v2/students/${suah}/lesson-reports`);
  const { session_id } = await api("/v2/admin/class-sessions", "POST", { lesson_id: lessons[0].lesson_id });
  const board = await api(`/v2/class/${session_id}/boards`, "POST", { blank: true, title: "e2e 판서" });
  await t.goto(`${BASE}/v2/class/${session_id}`);
  await t.waitForTimeout(2500);
  // the board is the topmost canvas of the board view; draw a stroke with the mouse
  const cv = t.locator("canvas").last();
  const box = await cv.boundingBox();
  assert.ok(box && box.width > 100, "board canvas is visible");
  await t.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await t.mouse.down();
  for (let i = 1; i <= 12; i++) await t.mouse.move(box.x + box.width * (0.3 + i * 0.02), box.y + box.height * (0.3 + i * 0.01), { steps: 2 });
  await t.mouse.up();
  await t.getByText("저장됨").first().waitFor({ timeout: 15000 });
  const saved = await api(`/v2/class/${session_id}/boards/${board.id}`);
  const strokes = (b) => Object.values(b.pages || {}).reduce((n, p) => n + ((p.ink || p).items || []).length, 0);
  assert.ok(strokes(saved) >= 1, `stroke saved: ${JSON.stringify(saved).slice(0, 300)}`);
  await t.reload();
  await t.waitForTimeout(2500);
  await t.screenshot({ path: `${shots}/aimon-class-board.png` });

  step("teacher: end → publish the board → student sees it in 수업 자료실");
  await api(`/v2/class/${session_id}/end`, "POST", {});
  await api(`/v2/class/${session_id}/publish`, "POST", { boards: [{ board_id: board.id }], publish_report: false });
  await s.goto(`${BASE}/v2/reports?tab=boards`);
  await s.getByText("e2e 판서").first().waitFor({ timeout: 15000 });
  await s.screenshot({ path: `${shots}/aimon-student-boards.png`, fullPage: true });

  step("Builder: AIMON blocks inside a STUDIO page (student)");
  await s.goto(`${BASE}/v2/embed/home_focus?ws=${WS}`);
  await s.getByRole("heading", { name: /김수아님/ }).waitFor();
  console.log("E2E OK");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
