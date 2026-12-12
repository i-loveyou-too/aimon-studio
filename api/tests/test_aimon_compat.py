"""The existing AIMON 2.x API running on STUDIO records: logins, who may see what, writes logged as tool runs
with undo, the hidden-assignment rule, parent links, and workspace isolation."""

from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def demo():
    from studio.aimon import demo as D
    from studio.main import app

    c = TestClient(app)
    ws = f"am-{uuid.uuid4().hex[:6]}"
    ids = D.build(c, ws)
    D.seed_legacy(ws)
    return {"c": c, "ws": ws, "ids": ids}


def _login(c: TestClient, who: str, ws: str) -> dict:
    r = c.post("/auth/login", json={"email": f"{who}@aimon.demo", "password": "password123"})
    assert r.status_code == 200, r.text
    c.cookies.clear()
    return {"Authorization": f"Bearer {r.json()['token']}", "x-studio-ws": ws}


def _n(c, h, name: str) -> int:
    r = c.get("/v2/admin/students", headers=h)
    assert r.status_code == 200, r.text
    rows = r.json()["students"]
    return next(s["id"] for s in rows if s["name"] == name)


def test_phone_login_and_student_screens(demo):
    c, ws = demo["c"], demo["ws"]
    c.cookies.clear()
    assert c.post("/auth/student-login", json={"phone": "010-1111-2222"}).status_code == 400  # no academy chosen
    assert c.post(f"/aimon/channel/{ws}").status_code == 200
    r = c.post("/auth/student-login", json={"phone": "010-1111-2222"})
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["name"] == "김수아"
    week = c.get(f"/v2/students/{me['id']}/week")
    assert week.status_code == 200 and len(week.json()["days"]) == 7
    tasks = c.get(f"/v2/students/{me['id']}/assignments").json()
    assert any(t["title"].startswith("FIX 07") for t in tasks)
    assert c.get("/student/auth/me").json()["id"] == me["id"]
    t = _login(c, "teacher", ws)
    juri = _n(c, t, "김주리")
    assert c.get(f"/v2/students/{juri}/week", headers={"x-studio-ws": ws}).status_code in (401, 403)
    c.cookies.clear()
    # a profile with no linked login cannot log in by phone
    c.post(f"/aimon/channel/{ws}")
    assert c.post("/auth/student-login", json={"phone": "01000009001"}).status_code == 403
    c.cookies.clear()


def test_roles(demo):
    c, ws = demo["c"], demo["ws"]
    s = _login(c, "suah", ws)
    p = _login(c, "parent", ws)
    j = _login(c, "juri", ws)
    t = _login(c, "teacher", ws)
    suah = _n(c, t, "김수아")
    assert c.get("/v2/admin/students", headers=s).status_code == 403
    assert c.get("/v2/class/1", headers=p).status_code == 403
    assert c.get(f"/v2/students/{suah}/week", headers=p).status_code == 200  # parent of 김수아
    assert c.get(f"/v2/students/{suah}/week", headers=j).status_code == 403
    assert c.get("/v2/admin/students", headers=t).status_code == 200


def test_write_is_a_tool_run_with_undo(demo):
    c, ws = demo["c"], demo["ws"]
    t = _login(c, "teacher", ws)
    suah = _n(c, t, "김수아")
    r = c.post("/v2/admin/assignments", headers=t,
               json={"student_id": suah, "title": "PATCH 09 수열 점화식", "due_at": "2030-01-05T09:00:00Z"})
    assert r.status_code == 201, r.text
    aid = r.json()["id"]
    runs = c.get(f"/w/{ws}/runs", headers=t).json()["runs"]
    run = next(x for x in runs if x["tool"].startswith("aimon."))
    assert run["undoable"]
    s = _login(c, "suah", ws)
    assert any(a["id"] == aid for a in c.get(f"/v2/students/{suah}/assignments", headers=s).json())
    u = c.post(f"/w/{ws}/runs/{run['id']}/undo", headers=t)
    assert u.status_code == 200, u.text
    assert not any(a["id"] == aid for a in c.get(f"/v2/students/{suah}/assignments", headers=s).json())


def test_hidden_assignment_rule(demo):
    c, ws = demo["c"], demo["ws"]
    t = _login(c, "teacher", ws)
    s = _login(c, "suah", ws)
    suah = _n(c, t, "김수아")
    a = c.post("/v2/admin/assignments", headers=t,
               json={"student_id": suah, "title": "숨길 과제", "due_at": "2030-01-06T09:00:00Z"}).json()
    r = c.post("/v2/admin/assignments/bulk", headers=t, json={"ids": [a["id"]], "action": "hide"})
    assert r.status_code == 200, r.text
    assert not any(x["id"] == a["id"] for x in c.get(f"/v2/students/{suah}/assignments", headers=s).json())
    teacher_rows = c.get("/v2/admin/assignments", headers=t).json()
    rows = teacher_rows if isinstance(teacher_rows, list) else teacher_rows.get("items", [])
    assert any(x["id"] == a["id"] for x in rows)  # the teacher still sees it, labelled
    c.post("/v2/admin/assignments/bulk", headers=t, json={"ids": [a["id"]], "action": "delete"})
    rows = c.get("/v2/admin/assignments", headers=t).json()
    rows = rows if isinstance(rows, list) else rows.get("items", [])
    assert not any(x["id"] == a["id"] for x in rows)


def test_parent_link_without_login(demo):
    c, ws = demo["c"], demo["ws"]
    t = _login(c, "teacher", ws)
    suah = _n(c, t, "김수아")
    tok = c.post(f"/v2/admin/students/{suah}/parent-link", headers=t).json()["token"]
    assert tok.startswith(f"{ws}.")
    c.cookies.clear()
    r = c.get(f"/v2/parent/{tok}")
    assert r.status_code == 200, r.text
    assert c.get(f"/v2/parent/{ws}.wrongtokenwrongtoken").status_code == 404


def test_workspace_isolation(demo, make_user):
    c, ws = demo["c"], demo["ws"]
    other = make_user("다른쌤")
    slug = other.channel()
    h = {"Authorization": f"Bearer {other.token}", "x-studio-ws": slug}
    assert c.get("/v2/admin/students", headers=h).json()["students"] == []
    assert c.get("/v2/admin/mock-attempts", headers=h).json() == []
    # naming someone else's channel does not get in
    assert c.get("/v2/admin/students", headers={**h, "x-studio-ws": ws}).status_code == 401


def test_class_board_ink_publish_student_sees(demo):
    """CLASS on records: start a lesson's class, open a blank board, save a page of ink, end, publish the board
    → the student finds it in 수업 자료실; the parent does not."""
    c, ws = demo["c"], demo["ws"]
    t = _login(c, "teacher", ws)
    s = _login(c, "suah", ws)
    p = _login(c, "parent", ws)
    suah = _n(c, t, "김수아")
    lesson = c.get(f"/v2/students/{suah}/lesson-reports", headers=s).json()[0]["lesson_id"]
    st = c.post("/v2/admin/class-sessions", headers=t, json={"lesson_id": lesson})
    assert st.status_code == 200, st.text
    sid = st.json()["session_id"]
    b = c.post(f"/v2/class/{sid}/boards", headers=t, json={"blank": True, "title": "삼각함수 판서"})
    assert b.status_code == 200, b.text
    board = b.json()
    key = board["layout"][0]["key"]
    ink = {"v": 1, "items": [{"id": "s1", "t": "pen", "c": "#D52B32", "w": 1.4, "pts": [10, 10, 0.5, 60, 40, 0.6, 120, 50, 0.5]}]}
    r = c.put(f"/v2/class/{sid}/boards/{board['id']}/pages/{key}", headers=t,
              json={"base_rev": 0, "ink": ink, "client_id": "tab-a"})
    assert r.status_code == 200, r.text
    # the same page from another tab, based on the old revision: merged stroke by stroke, nothing lost
    ink2 = {"v": 1, "items": [{"id": "s2", "t": "pen", "c": "#111", "w": 1.2, "pts": [5, 5, 0.5, 9, 9, 0.5]}]}
    r2 = c.put(f"/v2/class/{sid}/boards/{board['id']}/pages/{key}", headers=t,
               json={"base_rev": 0, "ink": ink2, "client_id": "tab-b"})
    assert r2.status_code == 200 and {i["id"] for i in r2.json()["ink"]["items"]} == {"s1", "s2"}
    assert c.post(f"/v2/class/{sid}/end", headers=t).status_code == 200
    pub = c.post(f"/v2/class/{sid}/publish", headers=t, json={"boards": [{"board_id": board["id"]}], "publish_report": False})
    assert pub.status_code == 200, pub.text
    groups = c.get(f"/v2/students/{suah}/class-boards", headers=s).json()
    assert any(it["title"] == "삼각함수 판서" for g in groups for it in g.get("items", g.get("versions", [])))
    assert c.get(f"/v2/students/{suah}/class-boards", headers=p).status_code in (401, 403)
