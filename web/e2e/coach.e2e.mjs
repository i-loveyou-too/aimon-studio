// PERSONAL AI in the browser: the student's "오늘" card from real records, the student asks the coach in words,
// the teacher's suggestion card → accept → undo.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE || "http://localhost:3000";
const id = Math.random().toString(36).slice(2, 8);
const shots = process.env.SHOTS || "/tmp";
const step = (s) => console.log("·", s);
const browser = await chromium.launch();
const ws = `co-${id}`;
const kstToday = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() + 9 * 3600e3 - n * 864e5).toISOString().slice(0, 10);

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

const tctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await tctx.newPage();
let student;
try {
  step("setup: teacher, modules, student account, an overdue worksheet, a lesson today, a study goal");
  await signup(page, "림쌤", `t-${id}@test.kr`);
  await page.evaluate(async (ws) => fetch("/api/workspaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: ws, name: "상승수학" }) }), ws);
  for (const m of ["students", "calendar", "checklist", "memo", "timer", "bank", "paper", "grade", "solve", "fix", "report", "coach"]) await api(page, "core.module_install", { module_id: m });
  const scx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
  student = await scx.newPage();
  await signup(student, "윤지", `s-${id}@test.kr`);
  await api(page, "core.member_add", { email: `s-${id}@test.kr`, role: "student" });
  const yj = await api(page, "students.student_create", { name: "정윤지", grade: "고2" });
  const me = await student.evaluate(async () => { const b = await (await fetch("/api/auth/me")).json(); return b.me || b; });
  await api(page, "students.link_account", { id: yj.id, account_id: me.id, as: "student" });
  const it = await api(page, "bank.item_create", { source: "자체", no: 1, form: "short", answer: "7", points: 4, text: "1+6 = ?" });
  const paper = await api(page, "paper.paper_create", { title: "수열 숙제 3회", item_ids: [it.id] });
  await api(page, "solve.assign", { paper_id: paper.id, student_ids: [yj.id], due: daysAgo(2) });
  await api(page, "calendar.event_create", { title: "윤지 수업", kind: "lesson", student_id: yj.id, starts_at: `${kstToday}T23:30:00+09:00` });
  await api(page, "core.module_configure", { module_id: "timer", settings: { daily_goal_minutes: 90 } });
  await api(page, "coach.note_create", { body: "이번 주 내신 대비 모드", student_id: yj.id, expires: kstToday });

  step("student opens their space: '오늘' card puts the overdue worksheet first");
  await student.goto(`${BASE}/w/${ws}`);
  const today = student.getByTestId("coach-today");
  await today.waitFor();
  const first = await today.locator("ol.today li").first().innerText();
  assert.match(first, /수열 숙제 3회/);
  assert.match(first, /지남/);
  assert.match(await today.innerText(), /윤지 수업/);
  assert.match(await today.innerText(), /내신 대비 모드/);
  step("student starts the study timer from the card");
  await today.getByRole("button", { name: "시작" }).click();
  await today.getByText("타이머").first().waitFor();
  await student.screenshot({ path: `${shots}/coach-student.png`, fullPage: true });

  step("student asks the coach in words");
  const agent = student.getByTestId("agent");
  await agent.locator("input").fill("오늘 뭐 해야 해?");
  await agent.getByRole("button", { name: "말하기" }).click();
  await agent.getByText(/오늘 \d+개/).waitFor();

  step("teacher: suggestion cards → accept (report built) → undo");
  await page.goto(`${BASE}/w/${ws}`);
  const sg = page.getByTestId("suggestions");
  await sg.getByRole("button", { name: "다시 살펴보기" }).click();
  await sg.getByText(/리포트를 만들까요/).waitFor();
  const card = sg.locator(".sugg", { hasText: "리포트를 만들까요" });
  await card.getByRole("button", { name: "그렇게 하기" }).click();
  await sg.getByText(/리포트를 만들어요/).waitFor();
  assert.equal((await api(page, "report.report_list", {})).items.length, 1);
  await page.screenshot({ path: `${shots}/coach-teacher.png`, fullPage: true });
  await sg.getByRole("button", { name: "되돌리기" }).click();
  await sg.getByText("되돌렸어요.").waitFor();
  assert.equal((await api(page, "report.report_list", {})).items.length, 0);
  await sg.getByText(/리포트를 만들까요/).waitFor();
  console.log("E2E OK");
} catch (e) {
  console.error("FAILED:", e.message.split("\n").slice(0, 4).join(" | "));
  await page.screenshot({ path: `${shots}/coach-fail.png` }).catch(() => {});
  if (student) await student.screenshot({ path: `${shots}/coach-fail-student.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
