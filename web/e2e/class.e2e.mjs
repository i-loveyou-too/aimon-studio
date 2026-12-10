// CLASS in the browser: teacher makes a lesson from a 2-page PDF + a photo, draws with the mouse (pen, red pen,
// highlighter, undo), strokes autosave per page, publishes → the student sees the lesson in 수업 자료실 with the same
// strokes (read-only) and downloads the 판서본 PDF. The parent sees nothing.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const ws = `cl-${id}`;
const PY = new URL("../../.venv/bin/python", import.meta.url).pathname;
const pdf = execFileSync(PY, ["-c", `
import io,sys
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
b=io.BytesIO(); c=canvas.Canvas(b,pagesize=A4)
for i in (1,2):
    c.setFont("Helvetica",28); c.drawString(72,760,f"Sequence lesson page {i}"); c.line(72,700,520,700); c.showPage()
c.save(); sys.stdout.buffer.write(b.getvalue())`]);

async function signup(p, name, email) {
  await p.goto(`${BASE}/login`);
  await p.getByText("처음이에요 → 가입").click();
  await p.getByLabel("이름").fill(name);
  await p.getByLabel("이메일").fill(email);
  await p.getByLabel("비밀번호").fill("password123");
  await p.getByRole("button", { name: "가입하기" }).click();
  await p.waitForURL(`${BASE}/`);
}
const api = (p, name, input = {}) => p.evaluate(async ([ws, name, input]) => {
  const r = await fetch(`/api/w/${ws}/tools/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input }) });
  const b = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(b));
  return b.results[0].output;
}, [ws, name, input]);
async function draw(p, pts) {
  const box = await p.getByTestId("board-ink").boundingBox();
  await p.mouse.move(box.x + pts[0][0] * box.width, box.y + pts[0][1] * box.height);
  await p.mouse.down();
  for (const [x, y] of pts.slice(1)) await p.mouse.move(box.x + x * box.width, box.y + y * box.height, { steps: 4 });
  await p.mouse.up();
}
const strokesShown = (p, n) => p.locator(`[data-testid=board-ink][data-strokes="${n}"]`).waitFor();

let student, parent;
try {
  step("teacher, channel, student + parent logins");
  await signup(page, "림쌤", `t-${id}@test.kr`);
  await page.evaluate(async (ws) => fetch("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: ws, name: "상승수학" }) }), ws);
  await api(page, "core.module_install", { module_id: "students" });
  student = await (await browser.newContext({ viewport: { width: 1100, height: 900 } })).newPage();
  parent = await (await browser.newContext()).newPage();
  await signup(student, "윤지", `s-${id}@test.kr`);
  await signup(parent, "윤지엄마", `p-${id}@test.kr`);
  await api(page, "core.member_add", { email: `s-${id}@test.kr`, role: "student" });
  await api(page, "core.member_add", { email: `p-${id}@test.kr`, role: "parent" });
  const yj = await api(page, "students.student_create", { name: "정윤지", grade: "고2" });
  await api(page, "students.student_create", { name: "김주리", grade: "고2" });
  const meS = await student.evaluate(async () => { const b = await (await fetch("/api/auth/me")).json(); return b.me || b; });
  const meP = await parent.evaluate(async () => { const b = await (await fetch("/api/auth/me")).json(); return b.me || b; });
  await api(page, "students.link_account", { id: yj.id, account_id: meS.id, as: "student" });
  await api(page, "students.link_account", { id: yj.id, account_id: meP.id, as: "parent" });

  step("수업 화면: module off → 켜기 → new lesson with a PDF and a photo for 정윤지");
  await page.goto(`${BASE}/w/${ws}/class`);
  await page.getByRole("button", { name: "켜기" }).click();
  await page.getByPlaceholder("수업 제목 (예: 수열 2강)").fill("수열 2강");
  const photo = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 800; c.height = 500;
    const g = c.getContext("2d"); g.fillStyle = "#f4f1e8"; g.fillRect(0, 0, 800, 500); g.fillStyle = "#111"; g.font = "40px serif"; g.fillText("a_n = 2n - 1", 60, 120);
    return Array.from(new Uint8Array(await (await new Promise((r) => c.toBlob(r, "image/png"))).arrayBuffer()));
  });
  await page.locator('input[name="files"]').setInputFiles([
    { name: "수열 프린트.pdf", mimeType: "application/pdf", buffer: pdf },
    { name: "칠판 사진.png", mimeType: "image/png", buffer: Buffer.from(photo) },
  ]);
  await page.getByLabel("정윤지").check();
  await page.getByRole("button", { name: "만들고 판서 시작" }).click();
  await page.waitForURL(`**/w/${ws}/class/**`);
  await page.getByTestId("pageno").filter({ hasText: "1 / 3" }).waitFor();
  await page.locator("[data-testid=board-bg][data-ready]").waitFor();

  step("draw: black pen, red pen on page 1 → autosaved");
  await draw(page, [[0.15, 0.2], [0.3, 0.25], [0.45, 0.22], [0.6, 0.3]]);
  await page.getByTitle("빨강 펜").click();
  await draw(page, [[0.2, 0.4], [0.25, 0.45], [0.35, 0.38]]);
  await strokesShown(page, 2);
  await page.getByTestId("saving").filter({ hasText: "저장됨" }).waitFor();

  step("page 2: highlighter, a mistake undone with ↶, then the eraser on page 3 (photo)");
  await page.getByRole("button", { name: "›" }).click();
  await page.getByTestId("pageno").filter({ hasText: "2 / 3" }).waitFor();
  await page.getByRole("button", { name: "형광펜" }).click();
  await draw(page, [[0.1, 0.1], [0.7, 0.1]]);
  await page.getByTitle("검정 펜").click();
  await draw(page, [[0.5, 0.5], [0.6, 0.6]]);
  await strokesShown(page, 2);
  await page.getByTitle("되돌리기 (Ctrl+Z)").click();
  await strokesShown(page, 1);
  await page.getByRole("button", { name: "›" }).click();
  await page.getByTestId("pageno").filter({ hasText: "3 / 3" }).waitFor();
  await draw(page, [[0.3, 0.6], [0.5, 0.62], [0.7, 0.6]]);
  await strokesShown(page, 1);
  await page.getByRole("button", { name: "지우개" }).click();
  await draw(page, [[0.5, 0.5], [0.5, 0.7]]);
  await strokesShown(page, 0);
  await draw(page, [[0.4, 0.4]]); // eraser on empty space does nothing
  await page.getByTitle("파랑 펜").click();
  await draw(page, [[0.2, 0.8], [0.8, 0.85]]);
  await strokesShown(page, 1);
  await page.waitForTimeout(1200);
  await page.getByTestId("saving").filter({ hasText: "저장됨" }).waitFor();
  const lid = page.url().split("/").at(-1);
  const g = await api(page, "class.lesson_get", { id: lid });
  assert.deepEqual(g.ink.map((k) => k.strokes.length).sort(), [1, 1, 2]);
  assert.deepEqual(g.ink.find((k) => k.page === 2).strokes[0].hl, true);
  await page.screenshot({ path: `${shots}/class-board.png` });

  step("reload: strokes come back from the server");
  await page.reload();
  await page.getByTestId("pageno").filter({ hasText: "1 / 3" }).waitFor();
  await strokesShown(page, 2);

  step("summary + publish → 판서본 PDF");
  await page.getByLabel(/오늘 배운 것/).fill("등차수열 일반항, 합 공식");
  await page.getByRole("button", { name: "판서본 PDF 만들기" }).click();
  await page.getByText(/판서본 PDF 3쪽을 만들어요/).waitFor();
  await page.getByRole("button", { name: "학생에게 공개" }).click();
  await page.getByRole("button", { name: "학생 공개 끄기" }).waitFor();
  const lesson = await api(page, "class.lesson_get", { id: lid });
  assert.equal(lesson.summary, "등차수열 일반항, 합 공식");
  assert.ok(lesson.published_at && lesson.board_file_id);

  step("student: 수업 자료실 on the home → lesson → same strokes, read-only → 판서본 PDF");
  await student.goto(`${BASE}/w/${ws}`);
  await student.getByRole("link", { name: /수열 2강/ }).click();
  await student.waitForURL(`**/class/${lid}`);
  await student.getByTestId("pageno").filter({ hasText: "1 / 3" }).waitFor();
  await strokesShown(student, 2);
  assert.equal(await student.getByTestId("pens").count(), 0);
  await student.getByText("등차수열 일반항, 합 공식").waitFor();
  const href = await student.getByTestId("board-pdf").getAttribute("href");
  const r = await student.request.get(new URL(href, BASE).href);
  assert.equal(r.status(), 200);
  assert.equal((await r.body()).subarray(0, 4).toString(), "%PDF");
  await student.locator("[data-testid=board-bg][data-ready]").waitFor();
  await student.screenshot({ path: `${shots}/class-student.png` });
  await student.goto(`${BASE}/w/${ws}/class`);
  await student.getByTestId("lesson").filter({ hasText: "수열 2강" }).waitFor();

  step("parent: nothing (lessons and boards are for students only)");
  assert.deepEqual((await api(parent, "class.lesson_list", {})).items, []);
  assert.equal((await parent.request.get(new URL(href, BASE).href)).status() >= 400, true);
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n").slice(0, 4).join(" | "));
  await page.screenshot({ path: `${shots}/class-fail.png` }).catch(() => {});
  if (student) await student.screenshot({ path: `${shots}/class-fail-student.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
