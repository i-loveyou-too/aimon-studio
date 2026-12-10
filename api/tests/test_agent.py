"""AGENT: natural language → plan (tool calls only) → real preview → approve → execute (via=agent) → undo."""

import json
import os

import pytest

NOW = "2027-01-04T10:00:00+09:00"  # Monday
GOLDEN = [json.loads(x) for x in open(os.path.join(os.path.dirname(__file__), "agent_golden.jsonl"), encoding="utf-8")]


def dig(obj, path):
    for k in path.split("."):
        obj = obj[int(k)] if isinstance(obj, list) else obj[k]
    return obj


@pytest.fixture()
def setup(room):
    """Classroom with students+calendar+checklist on (memo, timer off for the golden set), a project and a lesson."""
    t, w = room.t, room.w
    for m in ("memo", "timer"):
        t.out(w, "core.module_uninstall", {"module_id": m})
    p = t.out(w, "core.project_create", {"slug": "sys", "name": "상승수학"})["output"]
    t.out(w, "calendar.event_create", {"title": "윤지 수업", "kind": "lesson", "starts_at": "2027-01-05T19:00:00+09:00",
                                       "ends_at": "2027-01-05T21:00:00+09:00", "student_id": room.yj["id"]})
    return room, p


def plan(u, w, text, pid=None):
    r = u.post(f"/w/{w}/agent/plan", {"text": text, "project_id": pid, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.parametrize("case", GOLDEN, ids=[g["text"] for g in GOLDEN])
def test_golden(setup, case):
    room, p = setup
    pl = plan(room.t, room.w, case["text"], p["id"])
    assert pl["understood"], pl
    assert [s["tool"] for s in pl["steps"]] == case["tools"], pl["steps"]
    assert pl["error"] is None, pl["error"]
    assert len(pl["preview"]) == len(pl["steps"])  # the runtime really ran it (and rolled back)
    for path, want in case.get("check", {}).items():
        i, rest = path.split(".", 1)
        assert dig(pl["steps"][int(i)]["input"], rest) == want, (path, pl["steps"][int(i)]["input"])
    spec = pl["preview"][-1]["output"].get("spec")
    for aud, blocks in case.get("spec_blocks", {}).items():
        page = [pg for pg in spec["pages"] if pg["audience"] == aud][-1]
        assert [b["type"] for s in page["sections"] for b in s["blocks"]][-len(blocks):] == blocks
    if "spec_theme" in case:
        assert {k: spec["theme"][k] for k in case["spec_theme"]} == case["spec_theme"]
    if "spec_title" in case:
        assert spec["meta"]["title"] == case["spec_title"]


def test_plan_changes_nothing_until_execute_then_undo_all(setup):
    room, p = setup
    t, w = room.t, room.w
    pl = plan(t, w, "학생용 페이지 만들어줘", p["id"])
    assert t.out(w, "core.spec_get", {"project_id": p["id"]})["output"]["rev"] == 1  # preview left no trace
    assert "timer" not in {m["id"] for m in t.out(w, "core.module_catalog")["output"]["modules"] if m["installed"]}
    ex = t.post(f"/w/{w}/agent/execute", {"text": pl["text"], "steps": pl["steps"]}).json()
    assert len(ex["run_ids"]) == 2  # timer module on + spec patch
    spec = t.out(w, "core.spec_get", {"project_id": p["id"]})["output"]
    assert spec["rev"] == 2 and spec["spec"]["pages"][-1]["audience"] == "student"
    runs = t.get(f"/w/{w}/runs").json()["runs"]
    assert {r["via"] for r in runs[:2]} == {"agent"} and runs[0]["note"] == "학생용 페이지 만들어줘"
    hist = t.out(w, "core.spec_history", {"project_id": p["id"]})["output"]["history"]
    assert hist[0]["via"] == "agent" and hist[0]["message"].startswith("AI:")
    # one click undoes the whole plan
    assert t.post(f"/w/{w}/runs/undo", {"run_ids": ex["run_ids"]}).status_code == 200
    assert len(t.out(w, "core.spec_get", {"project_id": p["id"]})["output"]["spec"]["pages"]) == 1
    assert "timer" not in {m["id"] for m in t.out(w, "core.module_catalog")["output"]["modules"] if m["installed"]}


def test_agent_inherits_caller_permissions(setup):
    room, p = setup
    w = room.w
    # a student asking the agent to add a student: the plan exists but preview/execution is refused by the runtime
    pl = plan(room.s, w, "고2 김하늘 학생 추가해줘")
    assert pl["error"]["code"] == "forbidden"
    r = room.s.post(f"/w/{w}/agent/execute", {"text": "x", "steps": pl["steps"]})
    assert r.status_code == 403
    # but a student may add their own event
    pl = plan(room.s, w, "내일 오후 4시 영어 학원 일정 추가")
    assert pl["error"] is None and pl["steps"][0]["tool"] == "calendar.event_create"
    ex = room.s.post(f"/w/{w}/agent/execute", {"text": pl["text"], "steps": pl["steps"]}).json()
    assert ex["results"][0]["output"]["subject_id"] == room.yj["id"]


def test_ambiguous_student_asks(setup, make_user):
    room, p = setup
    t, w = room.t, room.w
    t.out(w, "students.student_create", {"name": "박윤지"})
    pl = plan(t, w, "윤지 휴원 처리")
    assert pl["steps"] == [] and pl["questions"][0]["kind"] == "student"
    assert {o["name"] for o in pl["questions"][0]["options"]} == {"정윤지", "박윤지"}
    assert plan(t, w, "정윤지 휴원 처리")["steps"][0]["tool"] == "students.set_status"


def test_unknown_request_and_llm_fallback(setup, monkeypatch):
    room, p = setup
    t, w = room.t, room.w
    pl = plan(t, w, "날씨 어때?")
    assert not pl["understood"] and pl["steps"] == []

    from studio.agent import llm as L
    from studio.routers import agent as A

    class Fake:
        def plan(self, ctx, text, c):
            ctx_blob = json.loads(L.context_blob(ctx, text, c))
            assert ctx_blob["students"] and ctx_blob["tools"]  # it gets the registry and the roster, scoped
            return L.to_plan(text, {"summary": "메모 추가", "steps": [
                {"tool": "memo.memo_create", "input_json": json.dumps({"body": "LLM이 만든 메모"}), "title": "메모"},
                {"tool": "rm.-rf", "input_json": "{}", "title": "없는 도구는 버려짐"}]})

    monkeypatch.setattr(A, "default_llm", lambda: Fake())
    pl = plan(t, w, "날씨 어때?")
    assert pl["source"] == "llm" and [s["tool"] for s in pl["steps"]] == ["memo.memo_create"]
    assert pl["error"]["code"] == "module_off"  # the runtime still checks what the model proposed


def test_plan_that_turns_a_module_on_then_uses_it_executes(setup):
    room, p = setup
    t, w = room.t, room.w
    pl = plan(t, w, "메모: 윤지 다음 주 결석")
    assert [s["tool"] for s in pl["steps"]] == ["core.module_install", "memo.memo_create"] and pl["error"] is None
    ex = t.post(f"/w/{w}/agent/execute", {"text": pl["text"], "steps": pl["steps"]})
    assert ex.status_code == 200, ex.text
    assert t.out(w, "memo.board")["output"]["items"][0]["body"] == "윤지 다음 주 결석"
