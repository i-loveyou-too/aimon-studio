"""Spec + patch flow through the tool runtime: versions, conflicts, validation, undo, approval, publish."""

from sqlalchemy import select

from studio.db import SessionLocal


def setup(make_user):
    u = make_user()
    w = u.channel()
    p = u.out(w, "core.project_create", {"slug": "math", "name": "상승수학"})
    return u, w, p


def test_create_patch_history_restore(make_user):
    u, w, p = setup(make_user)
    pid = p["output"]["id"]
    assert p["output"]["current_rev"] == 1 and p["undoable"]

    r = u.out(w, "core.spec_patch", {"project_id": pid, "base_rev": 1, "message": "제목 바꿈",
                                     "ops": [{"op": "replace", "path": "/meta/title", "value": "림쌤 수학"}]})
    assert r["output"]["rev"] == 2 and r["output"]["spec"]["meta"]["title"] == "림쌤 수학"

    # stale base_rev -> conflict (same idea as CLASS base_rev)
    c = u.tool(w, "core.spec_patch", {"project_id": pid, "base_rev": 1, "ops": [{"op": "replace", "path": "/meta/title", "value": "x"}]}, ok=False)
    assert c.status_code == 409 and c.json()["error"]["code"] == "conflict"

    hist = u.out(w, "core.spec_history", {"project_id": pid})["output"]["history"]
    assert [h["rev"] for h in hist] == [2, 1] and hist[0]["message"] == "제목 바꿈" and hist[0]["via"] == "ui"

    back = u.out(w, "core.spec_restore", {"project_id": pid, "rev": 1})["output"]
    assert back["rev"] == 3 and back["spec"]["meta"]["title"] == "상승수학"


def test_invalid_spec_is_rejected_and_nothing_saved(make_user):
    u, w, p = setup(make_user)
    pid = p["output"]["id"]
    bad = [
        [{"op": "add", "path": "/pages/0/sections/0/blocks/-", "value": {"id": "b1", "type": "nope.block"}}],
        [{"op": "add", "path": "/pages/-", "value": {"id": "home", "title": "중복", "path": "/x"}}],
        [{"op": "replace", "path": "/theme/accent", "value": "red"}],
        [{"op": "add", "path": "/hacker", "value": 1}],
        [{"op": "add", "path": "/flows/-", "value": {"id": "f", "name": "f", "trigger": {"kind": "schedule"}}}],
        [{"op": "add", "path": "/modules/ghost", "value": {}}],
    ]
    for ops in bad:
        r = u.tool(w, "core.spec_patch", {"project_id": pid, "base_rev": 1, "ops": ops}, ok=False)
        assert r.status_code == 422, (ops, r.text)
    assert u.out(w, "core.spec_get", {"project_id": pid})["output"]["rev"] == 1


def test_undo_any_run_and_undo_the_undo(make_user):
    u, w, p = setup(make_user)
    pid = p["output"]["id"]
    r = u.out(w, "core.spec_patch", {"project_id": pid, "base_rev": 1,
                                     "ops": [{"op": "replace", "path": "/theme/paper", "value": "grid"}]})
    un = u.post(f"/w/{w}/runs/{r['run_id']}/undo").json()
    assert un["output"]["spec"]["theme"]["paper"] == "plain"
    # the original run is now 'undone' and cannot be undone twice
    assert u.post(f"/w/{w}/runs/{r['run_id']}/undo").status_code == 400
    redo = u.post(f"/w/{w}/runs/{un['run_id']}/undo").json()
    assert redo["output"]["spec"]["theme"]["paper"] == "grid"
    runs = u.get(f"/w/{w}/runs").json()["runs"]
    assert [x["status"] for x in runs][:3] == ["done", "undone", "undone"]


def test_preview_changes_nothing(make_user):
    u, w, p = setup(make_user)
    pid = p["output"]["id"]
    r = u.tool(w, "core.spec_patch", {"project_id": pid, "base_rev": 1,
                                      "ops": [{"op": "replace", "path": "/meta/title", "value": "미리보기"}]}, preview=True).json()
    assert r["preview"] and r["results"][0]["output"]["spec"]["meta"]["title"] == "미리보기"
    assert u.out(w, "core.spec_get", {"project_id": pid})["output"]["spec"]["meta"]["title"] == "상승수학"
    assert all(x["tool"] != "core.spec_patch" for x in u.get(f"/w/{w}/runs").json()["runs"])


def test_batch_is_atomic(make_user):
    u, w, p = setup(make_user)
    pid = p["output"]["id"]
    r = u.post(f"/w/{w}/batch", {"calls": [
        {"tool": "core.spec_patch", "input": {"project_id": pid, "base_rev": 1, "ops": [{"op": "replace", "path": "/meta/title", "value": "1단계"}]}},
        {"tool": "core.spec_patch", "input": {"project_id": pid, "base_rev": 1, "ops": [{"op": "replace", "path": "/meta/title", "value": "충돌"}]}},
    ]})
    assert r.status_code == 409
    assert u.out(w, "core.spec_get", {"project_id": pid})["output"]["rev"] == 1  # first call rolled back too
    failed = [x for x in u.get(f"/w/{w}/runs").json()["runs"] if x["status"] == "failed"]
    assert len(failed) == 2  # failure is still recorded


def test_publish_needs_approval_and_public_view(make_user, client):
    u, w, p = setup(make_user)
    pid = p["output"]["id"]
    # the API (as UI) still needs explicit approval for irreversible tools
    r = u.tool(w, "core.spec_publish", {"project_id": pid}, ok=False)
    assert r.status_code == 409 and r.json()["error"]["code"] == "needs_approval"
    assert client.get(f"/public/{w}/math").status_code == 404
    u.out(w, "core.spec_patch", {"project_id": pid, "base_rev": 1, "ops": [
        {"op": "add", "path": "/pages/-", "value": {"id": "intro", "title": "소개", "path": "/intro", "audience": "public"}}]})
    u.out(w, "core.spec_publish", {"project_id": pid}, approved=True)
    pub = client.get(f"/public/{w}/math").json()
    assert pub["rev"] == 2 and [pg["id"] for pg in pub["spec"]["pages"]] == ["intro"]  # teacher pages hidden
    u.out(w, "core.project_archive", {"project_id": pid})
    assert client.get(f"/public/{w}/math").status_code == 404


def test_agent_and_flow_need_approval_for_changes(make_user):
    """The runtime itself (not only the HTTP layer) enforces approval for non-UI callers."""
    import uuid

    import pytest

    from studio.db import set_tenant
    from studio.modules.registry import ToolContext
    from studio.tools import runtime as rt

    u, w, p = setup(make_user)
    ws_id = uuid.UUID([x["id"] for x in u.get("/auth/me").json()["workspaces"] if x["slug"] == w][0])
    with SessionLocal() as db:
        set_tenant(db, ws_id, uuid.UUID(u.id))
        ctx = ToolContext(db=db, workspace_id=ws_id, actor_id=uuid.UUID(u.id), role="owner", via="agent")
        assert rt.run_tool(ctx, "core.project_list", {}).output["projects"]  # read: fine
        with pytest.raises(rt.NeedsApproval):
            rt.run_tool(ctx, "core.workspace_rename", {"name": "x"})
        o = rt.run_tool(ctx, "core.workspace_rename", {"name": "AI가 바꿈"}, approved=True)
        assert o.run_id and o.undo
        ctx.via = "flow"
        with pytest.raises(rt.ToolError):
            rt.run_tool(ctx, "core.spec_publish", {"project_id": p["output"]["id"]}, approved=True)  # not a flow tool
        db.rollback()


def test_verify_failure_rolls_back(make_user, monkeypatch):
    from studio.modules.registry import registry

    u, w, p = setup(make_user)
    t = registry.tools["core.workspace_rename"]
    monkeypatch.setattr(t, "verify", lambda ctx, d, r: "일부러 실패")
    r = u.tool(w, "core.workspace_rename", {"name": "바뀌면 안 됨"}, ok=False)
    assert r.status_code == 500 and r.json()["error"]["code"] == "verify_failed"
    assert u.out(w, "core.workspace_get")["output"]["name"] == "테스트 채널"


def test_registry_manifest(client):
    mods = {m["id"]: m for m in client.get("/registry").json()["modules"]}
    core = mods["core"]
    names = {t["name"]: t for t in core["tools"]}
    assert names["core.spec_patch"]["risk"] == "reversible"
    assert names["core.spec_publish"]["risk"] == "irreversible" and names["core.spec_publish"]["flow"] is False
    assert "properties" in names["core.spec_patch"]["input_schema"]


def test_module_install_flow(make_user):
    u = make_user()
    w = u.channel()
    cat = {m["id"]: m for m in u.out(w, "core.module_catalog")["output"]["modules"]}
    assert cat["core"]["installed"]
    r = u.tool(w, "core.module_uninstall", {"module_id": "core"}, ok=False)
    assert r.status_code == 403
    assert u.tool(w, "core.module_install", {"module_id": "ghost"}, ok=False).status_code == 404
