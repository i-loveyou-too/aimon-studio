// AGENT in the browser: say it → plan card (real preview) → 실행 → result visible → 전부 되돌리기.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
try {
  step("signup + channel");
  await page.goto(`${BASE}/login`);
  await page.getByText("처음이에요 → 가입").click();
  await page.getByLabel("이름").fill("림쌤");
  await page.getByLabel("이메일").fill(`a-${id}@test.kr`);
  await page.getByLabel("비밀번호").fill("password123");
  await page.getByRole("button", { name: "가입하기" }).click();
  await page.waitForURL(`${BASE}/`);
  await page.getByPlaceholder("채널 이름").fill("상승수학");
  await page.getByPlaceholder("주소 (영문").fill(`ag-${id}`);
  await page.getByRole("button", { name: "만들기" }).click();
  await page.getByText(`/ag-${id}`).click();
  await page.waitForURL(`**/w/ag-${id}`);

  const agent = page.getByTestId("agent");
  const say = async (t) => {
    await agent.locator("input").fill(t);
    await agent.getByRole("button", { name: "말하기" }).click();
    await agent.getByRole("button", { name: "실행" }).waitFor();
  };

  step("agent registers a student (turns the module on by itself)");
  await say("고2 정윤지 학생 추가해줘");
  assert.match(await agent.innerText(), /학생 관리 모듈 켜기/);
  await agent.getByRole("button", { name: "실행" }).click();
  await agent.getByText("전부 되돌리기").waitFor();
  await page.locator(".sheet", { hasText: "학생 추가" }).getByText("정윤지").waitFor();

  step("agent adds a lesson for the student");
  await say("윤지 내일 7시 수업 추가");
  await agent.getByRole("button", { name: "실행" }).click();
  await agent.getByText("전부 되돌리기").waitFor();

  step("agent builds a student page inside the editor");
  await page.getByPlaceholder("프로젝트 이름").fill("고2 관리반");
  await page.getByPlaceholder("주소 (예: g2)").fill("g2");
  await page.getByRole("button", { name: "새 프로젝트" }).click();
  await page.getByRole("link", { name: "편집" }).click();
  await page.getByTestId("rev").filter({ hasText: "rev 1" }).waitFor();
  const ed = page.getByTestId("agent");
  await ed.locator("input").fill("학생용 페이지 만들어줘");
  await ed.getByRole("button", { name: "말하기" }).click();
  await ed.getByRole("button", { name: "실행" }).waitFor();
  await page.screenshot({ path: `${shots}/agent-plan.png` });
  await ed.getByRole("button", { name: "실행" }).click();
  await page.getByTestId("rev").filter({ hasText: "rev 2" }).waitFor();
  await page.getByRole("button", { name: /학생 화면/ }).click();
  for (const b of ["할 일", "다가오는 일정", "공부 타이머", "D-day"]) await page.locator(".blk-head", { hasText: b }).first().waitFor();
  await page.screenshot({ path: `${shots}/agent-done.png` });

  step("undo the whole plan");
  await ed.getByText("전부 되돌리기").click();
  await page.getByTestId("rev").filter({ hasText: "rev 3" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /학생 화면/ }).count(), 0);
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n")[0]);
  await page.screenshot({ path: `${shots}/agent-fail.png` }).catch(() => {});
  console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 800));
  process.exitCode = 1;
} finally {
  await browser.close();
}
