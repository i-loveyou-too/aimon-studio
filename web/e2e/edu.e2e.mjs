// EDUCATION in the browser: upload questions → answers → worksheet PDF → assign → student solves → red-pen marks
// → report → parent link (logged out). Everything goes through real tools.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const ctxT = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctxT.newPage();
const ws = `edu-${id}`;

async function signup(p, name, email) {
  await p.goto(`${BASE}/login`);
  await p.getByText("처음이에요 → 가입").click();
  await p.getByLabel("이름").fill(name);
  await p.getByLabel("이메일").fill(email);
  await p.getByLabel("비밀번호").fill("password123");
  await p.getByRole("button", { name: "가입하기" }).click();
  await p.waitForURL(`${BASE}/`);
}
const api = (p, name, input = {}, approved = false) => p.evaluate(async ([ws, name, input, approved]) => {
  const r = await fetch(`/api/w/${ws}/tools/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input, approved }) });
  const b = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(b));
  return b.results[0].output;
}, [ws, name, input, approved]);

// question images: render small "question sheets" in a page and screenshot them (real PNG files)
async function questionPng(text) {
  const p = await ctxT.newPage();
  await p.setContent(`<div id=q style="width:520px;padding:18px;font:18px serif;background:#fff">${text}<br><br>① 1 &nbsp; ② 2 &nbsp; ③ 3 &nbsp; ④ 4 &nbsp; ⑤ 5</div>`);
  const b = await p.locator("#q").screenshot();
  await p.close();
  return b;
}

let student;
try {
  step("teacher signs up, makes a channel, turns education on");
  await signup(page, "림쌤", `t-${id}@test.kr`);
  await page.getByPlaceholder("채널 이름").fill("상승수학");
  await page.getByPlaceholder("주소 (영문").fill(ws);
  await page.getByRole("button", { name: "만들기" }).click();
  await page.getByText(`/${ws}`).click();
  await page.waitForURL(`**/w/${ws}`);
  await page.goto(`${BASE}/w/${ws}/edu`);
  await page.getByRole("button", { name: "모두 켜기" }).click();
  await page.getByText("문항 올리기").waitFor();

  step("a student with a login, linked to a profile");
  const ctxS = await browser.newContext({ viewport: { width: 900, height: 1000 } });
  student = await ctxS.newPage();
  await signup(student, "윤지", `s-${id}@test.kr`);
  await api(page, "core.member_add", { email: `s-${id}@test.kr`, role: "student" });
  const yj = await api(page, "students.student_create", { name: "정윤지", grade: "고2" });
  const me = await student.evaluate(async () => { const b = await (await fetch("/api/auth/me")).json(); return b.me || b; });
  await api(page, "students.link_account", { id: yj.id, account_id: me.id, as: "student" });
  await page.reload();

  step("upload 3 question images");
  const files = [];
  for (const [i, t] of ["수열 {a_n}에서 a_1=1, a_{n+1}=a_n+2 일 때 a_2 의 값은?", "lim (x→2) (x²-4)/(x-2) 의 값은?", "등비수열 첫째항 1, 공비 2일 때 a_3 은?"].entries())
    files.push({ name: `q${i + 1}.png`, mimeType: "image/png", buffer: await questionPng(`${i + 1}. ${t}`) });
  await page.locator('input[name="files"]').setInputFiles(files);
  await page.getByPlaceholder("출처 (예: 2025 6월 평가원)").fill("자체 제작 수열");
  await page.locator('input[name="unit"]').fill("수열");
  await page.locator('input[name="points"]').fill("4");
  await page.getByRole("button", { name: "넣기" }).click();
  await page.getByText("문항 3개를 넣었어요").waitFor();
  const rows = page.getByTestId("bank-table").locator("tbody tr");
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  for (const [i, a] of ["3", "4", "4"].entries()) {
    const inp = rows.nth(i).getByPlaceholder("정답");
    await inp.fill(a);
    await inp.press("Enter");
    await page.getByText("문항을 고쳐요").first().waitFor();
  }
  step("difficulty, tags and a solution file on the first item");
  await rows.nth(0).locator("select[name=difficulty]").selectOption("4");
  await page.getByText("문항을 고쳐요").first().waitFor();
  const tagIn = rows.nth(0).getByPlaceholder("쉼표로");
  await tagIn.fill("등차, 기본");
  await tagIn.press("Enter");
  await rows.nth(0).getByTestId("solution").locator("input[type=file]").setInputFiles({ name: "sol1.png", mimeType: "image/png", buffer: await questionPng("해설: a_2 = a_1 + 2 = 3") });
  await rows.nth(0).getByTestId("solution").getByText("✓ 보기").waitFor();
  const first = (await api(page, "bank.search", { tags: ["등차"] })).items;
  assert.equal(first.length, 1);
  assert.equal(first[0].difficulty, 4);
  assert.ok(first[0].solution_file_id);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/edu-bank.png` });

  step("pick all → worksheet → PDF → assign");
  for (let i = 0; i < 3; i++) await rows.nth(i).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /고른 3문항으로 학습지/ }).click();
  await page.getByPlaceholder("제목 (예: 수열 클리닉 1회)").fill("수열 클리닉 1회");
  await page.getByRole("button", { name: "만들고 PDF로" }).click();
  const prow = page.getByTestId("paper-table").locator("tbody tr", { hasText: "수열 클리닉 1회" });
  await prow.getByText("PDF 열기").waitFor();
  const pdfHref = await prow.getByText("PDF 열기").getAttribute("href");
  const pdf = await page.evaluate(async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer()).slice(0, 4).join(","), pdfHref);
  assert.equal(pdf, "37,80,68,70"); // %PDF
  await prow.getByLabel("정윤지").check();
  await prow.getByRole("button", { name: "내주기" }).click();
  await page.getByText("1명에게 내줘요").waitFor();

  step("student solves on the original images and submits");
  await student.goto(`${BASE}/w/${ws}`);
  await student.getByRole("link", { name: /수열 클리닉 1회/ }).click();
  await student.waitForURL(`**/w/${ws}/solve/**`);
  const qs = student.getByTestId("q");
  await qs.nth(2).waitFor();
  assert.equal(await qs.count(), 3);
  await student.waitForFunction(() => [...document.querySelectorAll(".q img")].every((im) => im.complete && im.naturalWidth > 100), null, { timeout: 10000 });
  await qs.nth(0).getByRole("button", { name: "③" }).click(); // right
  await qs.nth(1).getByRole("button", { name: "④" }).click(); // right
  await qs.nth(2).getByRole("button", { name: "②" }).click(); // wrong
  student.once("dialog", (d) => d.accept());
  await student.getByRole("button", { name: "제출하고 채점받기" }).click();
  await student.getByTestId("score").waitFor();
  assert.match(await student.getByTestId("score").innerText(), /8점/);
  assert.equal(await student.locator(".mark.o").count(), 2);
  assert.equal(await student.locator(".mark", { hasText: "✗" }).count(), 1);
  const sol = qs.first().getByRole("link", { name: "해설" });
  await sol.waitFor();
  assert.equal((await student.request.get(new URL(await sol.getAttribute("href"), BASE).href)).status(), 200);
  await student.screenshot({ path: `${shots}/edu-solved.png`, fullPage: true });

  step("the wrong one is queued for FIX");
  await page.getByRole("button", { name: "오답 복습" }).click();
  await page.reload();
  await page.getByRole("button", { name: "오답 복습" }).click();
  await page.getByText("PATCH 학습지 만들어 내주기").waitFor();

  step("report from real records → comment → parent link");
  await page.getByRole("button", { name: "리포트" }).click();
  await page.getByRole("button", { name: "실제 기록으로 만들기" }).click();
  await page.waitForURL(`**/w/${ws}/report/**`);
  await page.getByTestId("report").getByText("단원별 정답률").waitFor();
  await page.getByTestId("comment").fill("수열 계산은 안정적이에요. 등비수열 일반항을 한 번 더 정리해요.");
  await page.getByRole("button", { name: "총평 저장" }).click();
  await page.getByTestId("msg").filter({ hasText: "총평" }).waitFor();
  await page.getByRole("button", { name: "학부모 링크 만들기" }).click();
  await page.getByRole("button", { name: "공유", exact: true }).click();
  const link = await page.getByTestId("share-link").inputValue();
  assert.match(link, /\/r\//);

  const anon = await (await browser.newContext({ viewport: { width: 760, height: 1000 } })).newPage();
  await anon.goto(link);
  await anon.getByText("정윤지 학습 리포트").waitFor();
  const txt = await anon.getByTestId("report").innerText();
  assert.match(txt, /수열/);
  assert.match(txt, /2\/3 맞음/);
  assert.match(txt, /등비수열 일반항/);
  await anon.screenshot({ path: `${shots}/edu-report.png`, fullPage: true });
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n").slice(0, 6).join(" | "));
  await page.screenshot({ path: `${shots}/edu-fail.png` }).catch(() => {});
  if (student) await student.screenshot({ path: `${shots}/edu-fail-student.png` }).catch(() => {});
  console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 800));
  process.exitCode = 1;
} finally {
  await browser.close();
}
