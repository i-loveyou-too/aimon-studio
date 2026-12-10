// Phone-size editor (390×844): one column at a time via the tab bar. Add a block by tapping, tap it to edit props,
// then the automation tab works too. Same spec and tools as the desktop editor.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices["iPhone 13"] });
const page = await ctx.newPage();
const ws = `mo-${id}`;
const api = (name, input = {}) => page.evaluate(async ([ws, name, input]) => {
  const r = await fetch(`/api/w/${ws}/tools/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input }) });
  const b = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(b));
  return b.results[0].output;
}, [ws, name, input]);

try {
  step("teacher + channel + students + project");
  await page.goto(`${BASE}/login`);
  await page.getByText("처음이에요 → 가입").click();
  await page.getByLabel("이름").fill("림쌤");
  await page.getByLabel("이메일").fill(`m-${id}@test.kr`);
  await page.getByLabel("비밀번호").fill("password123");
  await page.getByRole("button", { name: "가입하기" }).click();
  await page.waitForURL(`${BASE}/`);
  await page.evaluate(async (ws) => fetch("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: ws, name: "상승수학" }) }), ws);
  await api("core.module_install", { module_id: "students" });
  await api("students.student_create", { name: "정윤지", grade: "고2" });
  const proj = await api("core.project_create", { slug: "mo", name: "모바일 관리" });

  step("editor on a phone: only the canvas shows, tab bar on top");
  await page.goto(`${BASE}/w/${ws}/p/${proj.id}`);
  await page.getByTestId("rev").filter({ hasText: "rev 1" }).waitFor();
  const tabs = page.getByTestId("pane-tabs");
  await tabs.waitFor();
  assert.equal(await page.locator(".editor > aside.left").isVisible(), false);
  assert.equal(await page.locator(".editor > aside.right").isVisible(), false);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 400, `page is ${width}px wide`);

  step("tap 페이지·블록 → tap a block → back on the canvas with the block added");
  await tabs.getByRole("button", { name: "페이지·블록" }).tap();
  await page.locator('[data-block="students.roster"]').tap();
  await page.getByTestId("rev").filter({ hasText: "rev 2" }).waitFor();
  await page.locator(".blk", { hasText: "정윤지" }).waitFor();
  assert.equal(await page.locator(".editor > aside.left").isVisible(), false);

  step("tap the block → its settings open → save");
  await page.locator('[data-blk^="roster-"]').tap();
  await tabs.getByRole("button", { name: "블록 설정" }).waitFor();
  await page.locator("aside.right").getByLabel("제목").fill("우리 반");
  await page.getByRole("button", { name: "저장", exact: true }).tap();
  await page.getByTestId("rev").filter({ hasText: "rev 3" }).waitFor();
  await page.screenshot({ path: `${shots}/mobile-props.png` });
  await page.getByRole("button", { name: "닫기" }).tap();
  await page.locator(".bview h3", { hasText: "우리 반" }).waitFor();
  await page.screenshot({ path: `${shots}/mobile-canvas.png` });

  step("automation tab works on a phone too");
  await tabs.getByRole("button", { name: "설정·자동화" }).tap();
  await page.getByRole("button", { name: /^자동화/ }).tap();
  await page.getByRole("button", { name: "빈 자동화 만들기" }).tap();
  await page.getByTestId("rev").filter({ hasText: "rev 4" }).waitFor();
  await page.screenshot({ path: `${shots}/mobile-flow.png` });
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n").slice(0, 4).join(" | "));
  await page.screenshot({ path: `${shots}/mobile-fail.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
