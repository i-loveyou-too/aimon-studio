// PLATFORM in the browser: start a system from the built-in template → it opens as a full project (pages, modules,
// automations) → save it as a public template → another channel starts from it → usage meters → toast undo.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();

async function teacher(name, email, slug) {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
  await p.goto(`${BASE}/login`);
  await p.getByText("처음이에요 → 가입").click();
  await p.getByLabel("이름").fill(name);
  await p.getByLabel("이메일").fill(email);
  await p.getByLabel("비밀번호").fill("password123");
  await p.getByRole("button", { name: "가입하기" }).click();
  await p.waitForURL(`${BASE}/`);
  await p.getByPlaceholder("채널 이름").fill(`${name} 채널`);
  await p.getByPlaceholder("주소 (영문").fill(slug);
  await p.getByRole("button", { name: "만들기" }).click();
  await p.getByText(`/${slug}`).click();
  await p.waitForURL(`**/w/${slug}`);
  return p;
}

let page;
try {
  step("teacher A starts '수학 관리반' from the built-in template");
  page = await teacher("림쌤", `a-${id}@test.kr`, `pa-${id}`);
  await page.getByRole("button", { name: "템플릿으로 시작" }).click();
  const tp = page.getByTestId("templates");
  await tp.locator(".tpl", { hasText: "수학 관리반" }).click();
  await tp.locator('input[name="name"]').fill("고2 관리반");
  await tp.locator('input[name="slug"]').fill("g2");
  await tp.getByRole("button", { name: "이 템플릿으로 시작" }).click();
  await page.getByText(/모듈 12개를 켜요/).waitFor();
  await page.locator(".sheet", { hasText: "고2 관리반" }).getByRole("link", { name: "편집" }).waitFor();
  await page.getByTestId("usage").waitFor();
  await page.screenshot({ path: `${shots}/platform-start.png`, fullPage: true });

  step("the project is a full system: 3 pages and 2 automations");
  await page.locator(".sheet", { hasText: "고2 관리반" }).getByRole("link", { name: "편집" }).click();
  await page.waitForURL(/\/p\//);
  for (const t of [/강사 홈 강사$/, /^· 학생 학생$/, /^· 학부모 학부모$/]) await page.getByRole("button", { name: t }).waitFor();
  await page.getByRole("button", { name: /^자동화 2/ }).waitFor();

  step("save as a public template");
  await page.getByRole("button", { name: "템플릿으로 저장" }).click();
  const dlg = page.getByTestId("save-template");
  await dlg.locator('input[name="name"]').fill(`림쌤 관리반 ${id}`);
  await dlg.locator('input[name="pub"]').check();
  await dlg.getByRole("button", { name: "저장" }).click();
  await page.getByText(/템플릿으로 저장해요/).waitFor();

  step("teacher B (another channel) starts from A's public template");
  const b = await teacher("다른쌤", `b-${id}@test.kr`, `pb-${id}`);
  await b.getByRole("button", { name: "템플릿으로 시작" }).click();
  const tpb = b.getByTestId("templates");
  await tpb.locator(".tpl", { hasText: `림쌤 관리반 ${id}` }).click();
  await tpb.locator('input[name="slug"]').fill("copy");
  await tpb.getByRole("button", { name: "이 템플릿으로 시작" }).click();
  await b.getByText(/으로 .*을\(를\) 만들어요/).waitFor();
  await b.locator(".sheet", { hasText: `림쌤 관리반 ${id}` }).getByRole("link", { name: "편집" }).waitFor();

  step("undo the start from the toast: project archived");
  await b.locator(".toast").getByRole("button", { name: "되돌리기" }).click();
  await b.getByText("보관됨").waitFor();
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n").slice(0, 4).join(" | "));
  if (page) await page.screenshot({ path: `${shots}/platform-fail.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
