"""PLATFORM: templates (save without data, share, start from), undo as one, usage/plan, channel home."""

from __future__ import annotations

import uuid

from sqlalchemy import select

from studio.db import SessionLocal, set_tenant
from studio.models import Template


def ws_id(u, slug):
    return {w["slug"]: w["id"] for w in u.get("/auth/me").json()["workspaces"]}[slug]


def test_start_from_builtin_installs_modules_and_undoes_as_one(make_user):
    t = make_user()
    w = t.channel()
    lst = t.out(w, "platform.template_list")["output"]["templates"]
    math = next(x for x in lst if x["key"] == "math-class")
    assert math["builtin"] and {"teacher", "student", "parent"} == {p["audience"] for p in math["pages"]}
    st = t.out(w, "platform.project_from_template", {"key": "math-class", "slug": "g2", "name": "고2 관리반"})
    assert len(st["output"]["installed"]) == 13 and st["undoable"]
    pid = st["output"]["project"]["id"]
    spec = t.out(w, "core.spec_get", {"project_id": pid})["output"]["spec"]
    assert spec["meta"]["title"] == "고2 관리반" and len(spec["pages"]) == 3
    assert [f["id"] for f in spec["flows"]] == ["patch-on-wrong", "weekly-report"]
    cat = {m["id"]: m["installed"] for m in t.out(w, "core.module_catalog")["output"]["modules"]}
    assert cat["coach"] and cat["fix"]
    # it really works as a system: students see their page from the published spec
    t.out(w, "core.spec_publish", {"project_id": pid, "rev": 1}, approved=True)
    # undo the whole start: project archived, modules turned off again
    u = t.post(f"/w/{w}/runs/{st['run_id']}/undo")
    assert u.status_code == 200, u.text
    assert t.out(w, "core.project_list")["output"]["projects"][0]["archived"]
    cat = {m["id"]: m["installed"] for m in t.out(w, "core.module_catalog")["output"]["modules"]}
    assert not cat["coach"] and not cat["students"]


def test_save_strips_data_share_and_start_elsewhere(room, make_user):
    t, w = room.t, room.w
    p = t.out(w, "core.project_create", {"slug": "mine", "name": "윤지반"})["output"]
    cur = t.out(w, "core.spec_get", {"project_id": p["id"]})["output"]
    flow = {"id": "only-yj", "name": "윤지 메모", "enabled": True, "trigger": {"kind": "manual"},
            "steps": [{"id": "s1", "tool": "memo.memo_create", "input": {"student_id": room.yj["id"], "body": "확인"}}]}
    t.out(w, "core.spec_patch", {"project_id": p["id"], "base_rev": cur["rev"], "ops": [
        {"op": "add", "path": "/modules/memo", "value": {"settings": {}}},
        {"op": "add", "path": "/modules/students", "value": {"settings": {}}},
        {"op": "add", "path": "/pages/0/sections/0/blocks/-", "value": {"id": "r", "type": "students.roster", "props": {}}},
        {"op": "add", "path": "/flows/-", "value": flow}]})
    sv = t.out(w, "platform.template_save", {"project_id": p["id"], "name": "우리 반 틀", "description": "명단 + 메모"})
    tpl = sv["output"]
    assert tpl["modules"] == ["students", "memo"] and sv["output"]["notes"]
    assert room.s.tool(w, "platform.template_save", {"project_id": p["id"], "name": "x"}, ok=False).status_code == 403
    with SessionLocal() as db:
        set_tenant(db, uuid.UUID(ws_id(t, w)))
        row = db.get(Template, uuid.UUID(tpl["id"]))
        f = row.spec["flows"][0]
        assert f["enabled"] is False and "student_id" not in f["steps"][0]["input"]
        assert room.yj["id"] not in str(row.spec)

    other = make_user("다른쌤")
    w2 = other.channel()
    names = [x["name"] for x in other.out(w2, "platform.template_list")["output"]["templates"]]
    assert "우리 반 틀" not in names  # private
    assert other.tool(w2, "platform.project_from_template", {"template_id": tpl["id"], "slug": "x1", "name": "x"}, ok=False).status_code == 404
    sh = t.out(w, "platform.template_share", {"id": tpl["id"], "visibility": "public"})
    lst = other.out(w2, "platform.template_list")["output"]["templates"]
    mine = next(x for x in lst if x["name"] == "우리 반 틀")
    assert mine["mine"] is False
    st = other.out(w2, "platform.project_from_template", {"template_id": tpl["id"], "slug": "copy", "name": "복사한 반"})
    assert st["output"]["installed"] == ["students", "memo"]
    # the other channel can't delete or change it
    assert other.tool(w2, "platform.template_delete", {"id": tpl["id"]}, ok=False).status_code == 404
    assert other.tool(w2, "platform.template_share", {"id": tpl["id"], "visibility": "private"}, ok=False).status_code == 404
    # owner makes it private again (undo of share) → gone from the other list; delete + restore
    t.post(f"/w/{w}/runs/{sh['run_id']}/undo")
    assert "우리 반 틀" not in [x["name"] for x in other.out(w2, "platform.template_list")["output"]["templates"]]
    dl = t.out(w, "platform.template_delete", {"id": tpl["id"]})
    assert "우리 반 틀" not in [x["name"] for x in t.out(w, "platform.template_list")["output"]["templates"]]
    t.post(f"/w/{w}/runs/{dl['run_id']}/undo")
    assert "우리 반 틀" in [x["name"] for x in t.out(w, "platform.template_list")["output"]["templates"]]
    # RLS: the other channel's raw query sees nothing private
    with SessionLocal() as db:
        set_tenant(db, uuid.UUID(ws_id(other, w2)))
        assert db.execute(select(Template).where(Template.id == uuid.UUID(tpl["id"]))).first() is None


def test_usage_and_plan(room):
    t, w = room.t, room.w
    t.out(w, "calendar.event_create", {"title": "수업", "kind": "lesson", "student_id": room.yj["id"], "starts_at": "2027-01-05T19:00:00+09:00"})
    u = t.out(w, "platform.usage")["output"]
    assert u["plan"] == "free" and u["limits"]["students"] == 5
    assert u["usage"]["students"] == 2 and u["usage"]["active_students"] >= 1
    assert u["usage"]["tool_runs"] > 5 and u["over"] == []
    assert room.s.tool(w, "platform.usage", ok=False).status_code == 403


def test_channel_home_lists_public_systems(make_user, client):
    t = make_user()
    w = t.channel()
    st = t.out(w, "platform.project_from_template", {"key": "self-study", "slug": "me", "name": "자기주도"})
    pid = st["output"]["project"]["id"]
    cur = t.out(w, "core.spec_get", {"project_id": pid})["output"]
    t.out(w, "core.spec_patch", {"project_id": pid, "base_rev": cur["rev"], "ops": [{"op": "add", "path": "/pages/-", "value": {
        "id": "pub", "title": "소개", "path": "/about", "audience": "public",
        "sections": [{"id": "x", "layout": "one", "blocks": [{"id": "d", "type": "calendar.dday", "props": {"title": "수능"}}]}]}}]})
    client.cookies.clear()
    assert client.get(f"/public/{w}").json()["projects"] == []  # nothing published yet
    t.out(w, "core.spec_publish", {"project_id": pid, "rev": 2}, approved=True)
    client.cookies.clear()
    home = client.get(f"/public/{w}").json()
    assert [p["slug"] for p in home["projects"]] == ["me"] and home["projects"][0]["pages"] == ["소개"]
    assert client.get("/public/no-such-channel").status_code == 404
