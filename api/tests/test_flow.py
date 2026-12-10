"""FLOW: spec.flows run on events, schedules and by hand — through the same runtime, logged, undoable, approval-gated."""

from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from studio.db import SessionLocal
from studio.flow import cron
from studio.flow.engine import tick
from studio.flow.expr import ExprError, check, render, scope_for

from test_module_education import assign, edu, make_items  # noqa: F401  (edu is a fixture)

KST = ZoneInfo("Asia/Seoul")


# ---------------------------------------------------------------- building blocks


def test_expressions_are_safe_and_useful():
    sc = scope_for(date(2027, 1, 6), {"subject_id": "s1", "wrong": ["a", "b", "c"], "score": 55})
    assert render("{{event.wrong}}", sc) == ["a", "b", "c"]
    assert render({"x": "학습지 {{event.score}}점 ({{today}})", "y": ["{{week_start}}"]}, sc) == {"x": "학습지 55점 (2027-01-06)", "y": ["2027-01-04"]}
    assert render("{{days_ago_6}}~{{days_later_1}}", sc) == "2026-12-31~2027-01-07"
    assert render("{{last_week_start}}/{{last_week_end}}", sc) == "2026-12-28/2027-01-03"
    assert check("len(event.wrong) >= 3", sc) and not check("len(event.wrong) >= 4", sc)
    assert check("event.score != null and event.score < 60", sc)
    assert check("not (event.score > 60) or false", sc)
    assert check("event.missing == null", sc)
    assert check("", sc)
    for bad in ("__import__('os')", "event.score <", "event.__class__", "nope.x == 1", "1 2"):
        with pytest.raises(ExprError):
            check(bad, sc)


def test_cron_kst():
    sun_21 = datetime(2027, 1, 10, 21, 0, tzinfo=KST)  # Sunday
    assert cron.matches("0 21 * * 0", sun_21) and cron.matches("0 21 * * 7", sun_21)
    assert not cron.matches("0 21 * * 1", sun_21) and not cron.matches("1 21 * * 0", sun_21)
    assert cron.matches("*/15 9-22 * * 1-5", datetime(2027, 1, 11, 9, 45, tzinfo=KST))
    assert cron.matches("0 8 1 * *", datetime(2027, 2, 1, 8, 0, tzinfo=KST))
    assert cron.describe("0 21 * * 0") == "매주 일요일 21:00"
    for bad in ("0 25 * * *", "* * *", "x * * * *"):
        with pytest.raises(cron.CronError):
            cron.parse(bad)


# ---------------------------------------------------------------- helpers


@pytest.fixture()
def lab(edu):
    t, w = edu.t, edu.w
    edu.pid = t.out(w, "core.project_create", {"slug": "sys", "name": "상승수학"})["output"]["id"]
    return edu


def add_flow(u, w, pid, recipe, params=None, flow_id=None, **over):
    b = u.out(w, "flow.recipe_build", {"recipe": recipe, "params": params or {}, "flow_id": flow_id})["output"]
    flow = {**b["flow"], **over}
    cur = u.out(w, "core.spec_get", {"project_id": pid})["output"]
    ops = [{"op": "add", "path": f"/modules/{m}", "value": {"settings": {}}} for m in b["modules"] if m not in cur["spec"]["modules"]]
    ops.append({"op": "add", "path": "/flows/-", "value": flow})
    return u.out(w, "core.spec_patch", {"project_id": pid, "base_rev": cur["rev"], "ops": ops, "message": b["title"]})


def runs(u, w, **kw):
    return u.out(w, "flow.runs", kw)["output"]["runs"]


# ---------------------------------------------------------------- event flows


def test_patch_paper_when_many_wrong(lab):
    t, w, s = lab.t, lab.w, lab.s
    add_flow(t, w, lab.pid, "patch_on_wrong", {"min_wrong": 2})
    items = make_items(t, w)
    _, a = assign(lab, items[:3])
    aid = a["output"]["assignments"][0]["id"]
    sub = s.out(w, "solve.submit", {"id": aid, "answers": {items[0]["id"]: "9", items[1]["id"]: "9", items[2]["id"]: "1"}})
    assert sub["output"]["status"] == "graded"
    [r] = runs(t, w)
    assert r["status"] == "done" and r["trigger"] == "event" and r["event"]["name"] == "grade.graded", r
    assert r["steps"][0]["tool"] == "fix.make_paper" and "2문항" in r["steps"][0]["summary"]
    mine = s.out(w, "solve.list")["output"]["items"]
    assert len(mine) == 2 and any("PATCH" in x["title"] for x in mine)
    # the flow's tool call is an ordinary logged run (via=flow) and can be undone
    log = t.get(f"/w/{w}/runs?limit=50").json()["runs"]
    fr = next(x for x in log if x["tool"] == "fix.make_paper")
    assert fr["via"] == "flow" and fr["undoable"]
    assert t.post(f"/w/{w}/runs/{fr['id']}/undo").status_code == 200
    assert len(s.out(w, "solve.list")["output"]["items"]) == 1


def test_condition_skips_and_disabled_flow_is_silent(lab):
    t, w, s = lab.t, lab.w, lab.s
    add_flow(t, w, lab.pid, "patch_on_wrong", {"min_wrong": 3})
    add_flow(t, w, lab.pid, "low_score_memo", {"below": 50}, flow_id="memo-off", enabled=False)
    items = make_items(t, w)
    _, a = assign(lab, items[:3])
    s.out(w, "solve.submit", {"id": a["output"]["assignments"][0]["id"], "answers": {items[0]["id"]: "9", items[1]["id"]: "12", items[2]["id"]: "1"}})
    rs = runs(t, w)
    assert [r["status"] for r in rs] == ["skipped"] and rs[0]["steps"][0]["status"] == "skipped"
    assert len(s.out(w, "solve.list")["output"]["items"]) == 1


def test_low_score_memo_and_welcome_checklist(lab):
    t, w, s = lab.t, lab.w, lab.s
    add_flow(t, w, lab.pid, "low_score_memo", {"below": 60})
    add_flow(t, w, lab.pid, "welcome_checklist", {"title": "첫 주", "items": ["교재 준비", "진단 학습지"]})
    items = make_items(t, w)
    _, a = assign(lab, items[:2])
    s.out(w, "solve.submit", {"id": a["output"]["assignments"][0]["id"], "answers": {items[0]["id"]: "9", items[1]["id"]: "12"}})
    memos = t.out(w, "memo.memo_list")["output"]["items"]
    assert len(memos) == 1 and memos[0]["body"].startswith("학습지 4점") and memos[0]["student_id"] == lab.yj["id"]
    assert s.out(w, "memo.memo_list")["output"]["items"] == []  # teacher memo stays private
    new = t.out(w, "students.student_create", {"name": "박하늘"})
    lists = t.out(w, "checklist.list_list", {"subject_id": new["output"]["id"]})["output"]["items"]
    assert len(lists) == 1 and [i["text"] for i in lists[0]["items"]] == ["교재 준비", "진단 학습지"]
    # undoing the student creation doesn't touch the flow's own run, which has its own undo
    assert {r["flow_id"] for r in runs(t, w)} == {"low-score-memo", "welcome-checklist"}


def test_flow_loops_stop(lab):
    t, w = lab.t, lab.w
    cur = t.out(w, "core.spec_get", {"project_id": lab.pid})["output"]
    loop = {"id": "loop", "name": "학생이 생기면 학생 만들기", "enabled": True,
            "trigger": {"kind": "event", "event": "students.student_created"},
            "steps": [{"id": "s1", "tool": "students.student_create", "input": {"name": "복제"}}]}
    t.out(w, "core.spec_patch", {"project_id": lab.pid, "base_rev": cur["rev"], "ops": [
        {"op": "add", "path": "/modules/students", "value": {"settings": {}}}, {"op": "add", "path": "/flows/-", "value": loop}]})
    before = len(t.out(w, "students.student_list")["output"]["items"])
    t.out(w, "students.student_create", {"name": "시작"})
    after = len(t.out(w, "students.student_list")["output"]["items"])
    assert after - before == 1 + 3  # the person's one + MAX_DEPTH generations, then it stops
    assert len(runs(t, w)) == 3


# ---------------------------------------------------------------- schedule + approval


def test_weekly_report_schedule_once_per_slot(lab):
    t, w = lab.t, lab.w
    add_flow(t, w, lab.pid, "weekly_report", {"weekday": 0, "hour": 21})
    sunday = datetime(2027, 1, 10, 21, 0, 30, tzinfo=KST)
    with SessionLocal() as db:
        mine = [r for r in tick(db, sunday) if str(r.project_id) == lab.pid]
    assert len(mine) == 1
    with SessionLocal() as db:  # same minute again: nothing new
        assert [r for r in tick(db, sunday) if str(r.project_id) == lab.pid] == []
    with SessionLocal() as db:  # wrong time: nothing
        assert [r for r in tick(db, datetime(2027, 1, 10, 20, 0, tzinfo=KST)) if str(r.project_id) == lab.pid] == []
    [r] = runs(t, w)
    assert r["status"] == "done" and r["trigger"] == "schedule" and len(r["steps"]) == 2
    reps = t.out(w, "report.report_list")["output"]["items"]
    assert sorted(x["start"] for x in reps) == ["2027-01-04", "2027-01-04"] and {x["end"] for x in reps} == {"2027-01-10"}


def test_irreversible_step_waits_for_approval(lab):
    t, w, p = lab.t, lab.w, lab.p
    add_flow(t, w, lab.pid, "weekly_report", {"weekday": 0, "hour": 21, "publish": True})
    with SessionLocal() as db:
        tick(db, datetime(2027, 1, 10, 21, 0, tzinfo=KST))
    [r] = runs(t, w, status="waiting")
    assert r["waiting"]["title"] == "리포트 공유" and r["waiting"]["count"] == 2
    assert p.out(w, "report.report_list")["output"]["items"] == []  # nothing shared yet
    # approval is itself irreversible: a click is not enough without approved=True
    assert t.tool(w, "flow.approve", {"id": r["id"]}, ok=False).json()["error"]["code"] == "needs_approval"
    assert lab.s.tool(w, "flow.approve", {"id": r["id"]}, approved=True, ok=False).status_code == 403
    ok = t.out(w, "flow.approve", {"id": r["id"]}, approved=True)
    assert ok["output"]["status"] == "done"
    assert len(p.out(w, "report.report_list")["output"]["items"]) == 1  # 윤지 parent sees 윤지's shared report

    # a second waiting run can be rejected
    with SessionLocal() as db:
        tick(db, datetime(2027, 1, 17, 21, 0, tzinfo=KST))
    [r2] = runs(t, w, status="waiting")
    t.out(w, "flow.reject", {"id": r2["id"]})
    assert runs(t, w, status="rejected")[0]["id"] == r2["id"]
    assert t.tool(w, "flow.approve", {"id": r2["id"]}, approved=True, ok=False).status_code == 409


def test_manual_run_permissions_and_spec_rules(lab):
    t, w = lab.t, lab.w
    add_flow(t, w, lab.pid, "weekly_report", {"weekday": 3, "hour": 7}, enabled=False)
    out = t.out(w, "flow.run", {"project_id": lab.pid, "flow_id": "weekly-report"})
    assert out["output"]["status"] == "done" and "2건" in out["summary"]
    assert lab.s.tool(w, "flow.run", {"project_id": lab.pid, "flow_id": "weekly-report"}, ok=False).status_code == 403
    assert t.tool(w, "flow.run", {"project_id": lab.pid, "flow_id": "nope"}, ok=False).status_code == 404
    cur = t.out(w, "core.spec_get", {"project_id": lab.pid})["output"]

    def bad(flow):
        r = t.tool(w, "core.spec_patch", {"project_id": lab.pid, "base_rev": cur["rev"], "ops": [{"op": "add", "path": "/flows/-", "value": flow}]}, ok=False)
        assert r.status_code == 422, r.text
        return r.json()["error"]["message"]

    base = {"id": "x", "name": "x", "trigger": {"kind": "manual"}}
    assert "자동화에서 쓸 수 없음" in bad({**base, "steps": [{"id": "s1", "tool": "core.spec_publish", "input": {}}]})
    assert "cron" in bad({**base, "trigger": {"kind": "schedule", "cron": "0 25 * * *"}, "steps": []})
    assert "조건" in bad({**base, "steps": [{"id": "s1", "tool": "report.build", "when": "x ~ 1", "input": {}}]})
    # a flow step that fails stops the run and says why
    cur = t.out(w, "core.spec_get", {"project_id": lab.pid})["output"]
    t.out(w, "core.spec_patch", {"project_id": lab.pid, "base_rev": cur["rev"], "ops": [{"op": "add", "path": "/flows/-", "value": {
        **base, "id": "broken", "steps": [{"id": "s1", "tool": "report.build", "input": {"student_id": lab.yj["id"], "start": "2027-01-10", "end": "2027-01-01"}}]}}]})
    br = t.out(w, "flow.run", {"project_id": lab.pid, "flow_id": "broken"})
    assert br["output"]["status"] == "failed" and "거꾸로" in br["summary"]


# ---------------------------------------------------------------- agent → flows (same spec)


def plan(u, w, text, pid=None):
    r = u.post(f"/w/{w}/agent/plan", {"text": text, "project_id": pid, "now": "2027-01-06T10:00:00+09:00"})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.parametrize("text,recipe,check_", [
    ("매주 일요일 밤 9시에 리포트 만들어줘", "weekly-report", {"trigger": {"kind": "schedule", "cron": "0 21 * * 0"}}),
    ("매주 금요일 오후 6시 30분마다 리포트 만들어서 학부모한테 공유해줘", "weekly-report", {"trigger": {"kind": "schedule", "cron": "30 18 * * 5"}, "steps_n": 2}),
    ("채점 후 오답 4개 이상이면 복습지 자동으로 내줘", "patch-on-wrong", {"when": "len(event.wrong) >= 4"}),
    ("학습지 50점 미만이면 메모 남겨줘", "low-score-memo", {"when": "event.score != null and event.score < 50"}),
    ("새 학생 오면 첫 주 할 일 만들어줘: 교재 사기, 진단평가", "welcome-checklist", {"items": ["교재 사기", "진단평가"]}),
])
def test_agent_builds_flows(lab, text, recipe, check_):
    pl = plan(lab.t, lab.w, text, lab.pid)
    assert pl["error"] is None, pl
    last = pl["steps"][-1]
    assert last["tool"] == "core.spec_patch", pl["steps"]
    flow = [o["value"] for o in last["input"]["ops"] if o["path"] == "/flows/-"][0]
    assert flow["id"] == recipe and flow["enabled"]
    if "trigger" in check_:
        assert flow["trigger"] == check_["trigger"]
    if "steps_n" in check_:
        assert len(flow["steps"]) == check_["steps_n"]
    if "when" in check_:
        assert flow["steps"][0]["when"] == check_["when"]
    if "items" in check_:
        assert [i["text"] for i in flow["steps"][0]["input"]["items"]] == check_["items"]


def test_agent_flow_then_it_runs(lab):
    t, w, s = lab.t, lab.w, lab.s
    pl = plan(t, w, "오답 2개 이상이면 복습지 자동으로 내줘", lab.pid)
    ex = t.post(f"/w/{w}/agent/execute", {"text": pl["text"], "steps": pl["steps"]})
    assert ex.status_code == 200, ex.text
    items = make_items(t, w)
    _, a = assign(lab, items[:3])
    s.out(w, "solve.submit", {"id": a["output"]["assignments"][0]["id"], "answers": {items[0]["id"]: "9", items[1]["id"]: "9", items[2]["id"]: "1"}})
    assert len(s.out(w, "solve.list")["output"]["items"]) == 2
    # without a project the agent explains instead of guessing
    pl = plan(t, w, "매주 일요일 밤 9시에 리포트 만들어줘")
    assert pl["steps"] == [] and "편집기" in pl["summary"]


def test_scheduler_runs_inside_the_api_when_turned_on(monkeypatch):
    import time as _t

    from fastapi.testclient import TestClient

    from studio.flow import scheduler
    from studio.main import create_app

    calls = []
    monkeypatch.setattr(scheduler, "tick", lambda db: calls.append(1) or [])
    monkeypatch.setenv("STUDIO_SCHEDULER", "1")
    monkeypatch.setenv("STUDIO_SCHEDULER_EVERY", "0.05")
    with TestClient(create_app()) as c:
        assert c.get("/health").status_code == 200
        _t.sleep(0.4)
    assert len(calls) >= 2
    n = len(calls)
    _t.sleep(0.2)
    assert len(calls) <= n + 1  # stopped with the app
    monkeypatch.delenv("STUDIO_SCHEDULER")
    calls.clear()
    with TestClient(create_app()):
        _t.sleep(0.2)
    assert calls == []
