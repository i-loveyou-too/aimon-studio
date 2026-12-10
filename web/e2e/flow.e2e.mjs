// FLOW in the browser: editor → 자동화 tab → recipe form → flow saved in the spec (new rev) → a real event runs it
// → the run shows in the panel. Then the agent adds a weekly report flow; a manual run with publish waits for approval.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const ws = `fl-${id}`;

const api = (p, name, input = {}, approved = false) => p.evaluate(async ([ws, name, input, approved]) => {
  const r = await fetch(`/api/w/${ws}/tools/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input, approved }) });
  const b = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(b));
  return b.results[0].output;
}, [ws, name, input, approved]);
const upload = (p, name) => p.evaluate(async ([ws, name]) => {
  const c = document.createElement("canvas"); c.width = 300; c.height = 80;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 300, 80); g.fillStyle = "#000"; g.font = "20px serif"; g.fillText(name, 10, 40);
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  const fd = new FormData(); fd.append("file", blob, `${name}.png`);
  return (await (await fetch(`/api/w/${ws}/files`, { method: "POST", body: fd })).json()).id;
}, [ws, name]);

let student;
try {
  step("teacher + channel + students + project (API, same tools as the UI)");
  await page.goto(`${BASE}/login`);
  await page.getByText("처음이에요 → 가입").click();
  await page.getByLabel("이름").fill("림쌤");
  await page.getByLabel("이메일").fill(`t-${id}@test.kr`);
  await page.getByLabel("비밀번호").fill("password123");
  await page.getByRole("button", { name: "가입하기" }).click();
  await page.waitForURL(`${BASE}/`);
  await page.evaluate(async (ws) => fetch("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: ws, name: "상승수학" }) }), ws);
  for (const m of ["students", "calendar", "checklist", "memo", "bank", "paper", "grade", "solve", "fix", "report"]) await api(page, "core.module_install", { module_id: m });
  const yj = await api(page, "students.student_create", { name: "정윤지", grade: "고2" });
  const proj = await api(page, "core.project_create", { slug: "sys", name: "상승수학 관리" });
  const items = [];
  for (const [i, a] of ["1", "2", "3"].entries()) items.push(await api(page, "bank.item_create", { source: "자체", no: i + 1, form: "choice", answer: a, points: 3, unit: "수열", file_id: await upload(page, `Q${i + 1}`) }));

  step("editor → 자동화 → recipe '오답이 많으면 복습지 내주기' (2개 이상)");
  await page.goto(`${BASE}/w/${ws}/p/${proj.id}`);
  await page.getByRole("button", { name: /^자동화/ }).click();
  const panel = page.getByTestId("flows");
  await panel.getByTestId("recipe").selectOption("patch_on_wrong");
  await panel.getByLabel(/틀린 문항 수/).fill("2");
  await panel.getByRole("button", { name: "이 자동화 켜기" }).click();
  await panel.getByText("오답 2개 이상이면 복습지").waitFor();
  await page.getByTestId("rev").filter({ hasText: "rev 2" }).waitFor();
  await panel.getByText("채점이 끝나면").waitFor();

  step("a real event: worksheet graded with 2 wrong → the flow assigns a PATCH worksheet");
  const paper = await api(page, "paper.paper_create", { title: "수열 1회", item_ids: items.map((x) => x.id) });
  const [as] = (await api(page, "solve.assign", { paper_id: paper.id, student_ids: [yj.id] })).assignments;
  await api(page, "solve.submit", { id: as.id, answers: { [items[0].id]: "5", [items[1].id]: "5", [items[2].id]: "3" } });
  await panel.getByRole("button", { name: "새로고침" }).click();
  const run = panel.getByTestId("flow-run").first();
  await run.getByText(/PATCH .* 2문항을 만들어 내줘요/).waitFor();
  assert.equal((await api(page, "solve.list", {})).items.length, 2);
  await page.screenshot({ path: `${shots}/flow-panel.png` });

  step("agent adds a weekly report flow that shares with parents (same spec)");
  const agent = page.getByTestId("agent");
  await agent.locator("input").fill("매주 일요일 밤 9시에 리포트 만들어서 학부모한테 공유해줘");
  await agent.getByRole("button", { name: "말하기" }).click();
  await agent.getByRole("button", { name: "실행" }).click();
  await agent.getByText("전부 되돌리기").waitFor();
  await page.getByTestId("rev").filter({ hasText: "rev 3" }).waitFor();
  await panel.getByText("매주 일요일 21:00 리포트").waitFor();

  step("run it now: reports are made, sharing waits for approval → approve");
  const card = panel.locator(".flow-card", { hasText: "매주 일요일 21:00 리포트" });
  await card.getByRole("button", { name: "지금 실행" }).click();
  await panel.getByTestId("flow-msg").filter({ hasText: "승인을 기다려요" }).waitFor();
  await panel.getByRole("button", { name: "승인", exact: true }).click();
  await panel.getByTestId("flow-msg").filter({ hasText: "실행했어요" }).waitFor();
  const reps = (await api(page, "report.report_list", {})).items;
  assert.equal(reps.length, 1);
  assert.ok(reps[0].published_at);
  await page.screenshot({ path: `${shots}/flow-approved.png` });

  step("node editing: blank automation → add steps from tool forms → reorder → remove → change trigger → run");
  await panel.getByRole("button", { name: "빈 자동화 만들기" }).click();
  const blank = panel.locator(".flow-card", { hasText: "새 자동화" });
  await blank.waitFor();
  const rev = (n) => page.getByTestId("rev").filter({ hasText: `rev ${n}` }).waitFor();
  await rev(4);
  await blank.getByTestId("step-tool").selectOption("memo.memo_create");
  await blank.locator("[name=body]").fill("{{today}} 점검 메모");
  await blank.getByRole("button", { name: "단계 넣기" }).click();
  await blank.getByTestId("node").filter({ hasText: "메모 만들기" }).waitFor();
  await rev(5);
  await blank.getByTestId("step-tool").selectOption("checklist.list_create");
  await blank.locator("[name=title]").fill("주간 점검");
  await blank.getByRole("button", { name: "단계 넣기" }).click();
  await blank.getByTestId("node").nth(1).filter({ hasText: "체크리스트 만들기" }).waitFor();
  await rev(6);
  await blank.getByTestId("node").nth(1).getByTitle("위로").click();
  await blank.getByTestId("node").first().filter({ hasText: "체크리스트 만들기" }).waitFor();
  await rev(7);
  await blank.getByTestId("node").nth(1).getByTitle("빼기").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".flow-card")].some((c) => c.textContent.includes("새 자동화") && c.querySelectorAll("[data-testid=node]").length === 1));
  await rev(8);
  await blank.getByText("직접 실행할 때").click();
  await blank.locator("select").first().selectOption("schedule");
  await blank.getByRole("button", { name: "저장", exact: true }).click();
  await blank.getByText(/매주 일요일 21:00/).waitFor();
  const before = (await api(page, "checklist.list_list", {})).items.length;
  await blank.getByRole("button", { name: "지금 실행" }).click();
  let after = before;
  for (let k = 0; k < 20 && after === before; k++) { await page.waitForTimeout(250); after = (await api(page, "checklist.list_list", {})).items.length; }
  assert.equal(after, before + 1);
  await page.screenshot({ path: `${shots}/flow-nodes.png` });
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n").slice(0, 4).join(" | "));
  await page.screenshot({ path: `${shots}/flow-fail.png` }).catch(() => {});
  console.error((await page.locator("aside.right").innerText().catch(() => "")).slice(0, 1200));
  process.exitCode = 1;
} finally {
  await browser.close();
}
