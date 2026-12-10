// End-to-end check of the Studio against a real API + DB. Run: node e2e/studio.e2e.mjs (servers on :3000/:8000)
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // preinstalled globally or as a dev dependency
import assert from "node:assert/strict";

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.error("pageerror:", e.message));
process.on("unhandledRejection", async (e) => {
  console.error("FAILED:", e.message.split("\n")[0]);
  await page.screenshot({ path: `${shots}/studio-fail.png` }).catch(() => {});
  console.error("url:", page.url(), "\nbody:", (await page.locator("body").innerText().catch(() => "")).slice(0, 600));
  process.exit(1);
});

try {
step("signup");
await page.goto(`${BASE}/login`);
await page.getByText("처음이에요 → 가입").click();
await page.getByLabel("이름").fill("림쌤");
await page.getByLabel("이메일").fill(`t-${id}@test.kr`);
await page.getByLabel("비밀번호").fill("password123");
await page.getByRole("button", { name: "가입하기" }).click();
await page.waitForURL(`${BASE}/`);

step("create channel");
await page.getByPlaceholder("채널 이름").fill("상승수학");
await page.getByPlaceholder("주소 (영문").fill(`ss-${id}`);
await page.getByRole("button", { name: "만들기" }).click();
await page.getByText(`/ss-${id}`).click();
await page.waitForURL(`**/w/ss-${id}`);

step("enable modules");
for (const m of ["학생 관리", "캘린더", "체크리스트"]) {
  const row = page.locator(".spread", { hasText: m }).filter({ has: page.getByRole("button", { name: "켜기" }) }).first();
  await row.getByRole("button", { name: "켜기" }).click();
  await page.locator(".spread", { hasText: m }).getByRole("button", { name: "끄기" }).first().waitFor();
}

step("add student");
await page.getByPlaceholder("학생 이름").fill("정윤지");
await page.getByPlaceholder("학년").fill("고2");
await page.getByRole("button", { name: "학생 추가" }).click();
await page.getByText("정윤지").waitFor();

step("create project and open editor");
await page.getByPlaceholder("프로젝트 이름").fill("고2 관리반");
await page.getByPlaceholder("주소 (예: g2)").fill("g2");
await page.getByRole("button", { name: "새 프로젝트" }).click();
await page.getByRole("link", { name: "편집" }).click();
await page.waitForURL("**/p/**");
await page.getByTestId("rev").filter({ hasText: "rev 1" }).waitFor();

step("drag a block from the palette into the empty section");
await page.locator('[data-block="students.roster"]').dragTo(page.locator('[data-drop="0:0"]'));
await page.getByTestId("rev").filter({ hasText: "rev 2" }).waitFor();
await page.locator(".blk", { hasText: "정윤지" }).waitFor(); // live data from the students module

step("click to add another block, then drag it above the first");
await page.locator('[data-block="calendar.agenda"]').click();
await page.getByTestId("rev").filter({ hasText: "rev 3" }).waitFor();
const order = async () => page.locator(".blk .blk-head span:first-child").allTextContents();
assert.deepEqual(await order(), ["학생 명단", "다가오는 일정"]);
await page.locator('[data-blk^="agenda-"]').dragTo(page.locator('[data-blk^="roster-"]'), { targetPosition: { x: 40, y: 8 } });
await page.getByTestId("rev").filter({ hasText: "rev 4" }).waitFor();
assert.deepEqual(await order(), ["다가오는 일정", "학생 명단"]);

step("edit block props through the schema form");
await page.locator('[data-blk^="agenda-"]').click();
await page.locator("aside.right").getByLabel("제목").fill("이번 주 일정");
await page.getByRole("button", { name: "저장", exact: true }).click();
await page.getByTestId("rev").filter({ hasText: "rev 5" }).waitFor();
await page.locator(".bview h3", { hasText: "이번 주 일정" }).waitFor();

step("reload keeps everything (saved spec)");
await page.reload();
await page.getByTestId("rev").filter({ hasText: "rev 5" }).waitFor();
assert.deepEqual(await order(), ["다가오는 일정", "학생 명단"]);

step("undo from the toast");
await page.locator('[data-block="calendar.dday"]').click();
await page.getByTestId("rev").filter({ hasText: "rev 6" }).waitFor();
await page.locator(".toast button", { hasText: "되돌리기" }).click();
await page.getByTestId("rev").filter({ hasText: "rev 7" }).waitFor();
assert.equal(await page.locator('[data-blk^="dday-"]').count(), 0);

step("restore an older version from history");
await page.locator(".hist-item", { hasText: /^2/ }).getByRole("button", { name: "이 버전으로" }).click();
await page.getByTestId("rev").filter({ hasText: "rev 8" }).waitFor();
assert.deepEqual(await order(), ["학생 명단"]);

step("add a public page with a D-day block, preview, publish");
await page.locator("aside select").first().selectOption("public");
await page.getByTestId("rev").filter({ hasText: "rev 9" }).waitFor();
await page.locator('[data-block="calendar.dday"]').click();
await page.getByTestId("rev").filter({ hasText: "rev 10" }).waitFor();
await page.getByRole("button", { name: "미리보기" }).click();
await page.locator(".dday").waitFor();
await page.screenshot({ path: `${shots}/studio-preview.png` });
await page.getByRole("button", { name: "편집" }).click();
await page.screenshot({ path: `${shots}/studio-editor.png` });
await page.getByRole("button", { name: "게시" }).click();
await page.locator(".sheet").getByRole("button", { name: "게시" }).click();
await page.getByText("게시 rev 10").waitFor();

step("public page works logged out");
const anon = await browser.newContext();
const pub = await anon.newPage();
await pub.goto(`${BASE}/c/ss-${id}/g2`);
await pub.locator(".dday").waitFor();
assert.equal(await pub.getByText("학생 명단").count(), 0); // teacher pages are not public
await pub.screenshot({ path: `${shots}/studio-public.png` });

} catch (e) {
  console.error("FAILED:", e.message.split("\n")[0]);
  await page.screenshot({ path: `${shots}/studio-fail.png` }).catch(() => {});
  console.error("url:", page.url(), "\nbody:", (await page.locator("body").innerText().catch(() => "")).slice(0, 800));
  await browser.close();
  process.exit(1);
}
await browser.close();
console.log("E2E OK");
