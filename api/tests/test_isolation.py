"""Data isolation: the API hides other workspaces, and PostgreSQL RLS enforces it underneath."""

import uuid

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from studio.db import SessionLocal, set_tenant
from studio.models import Project, SpecVersion, ToolRun


def test_other_workspace_is_invisible(make_user):
    a, b = make_user("A"), make_user("B")
    wa, wb = a.channel(), b.channel()
    p = a.out(wa, "core.project_create", {"slug": "math", "name": "수학"})["output"]

    # B cannot enter A's workspace at all (404, not 403: existence is not revealed)
    assert b.tool(wa, "core.project_list", ok=False).status_code == 404
    # B in its own workspace cannot reach A's project by id
    r = b.tool(wb, "core.spec_get", {"project_id": p["id"]}, ok=False)
    assert r.status_code == 404
    assert b.out(wb, "core.project_list")["output"]["projects"] == []


def test_rls_fails_closed_without_tenant(make_user):
    a = make_user()
    wa = a.channel()
    a.out(wa, "core.project_create", {"slug": "math", "name": "수학"})
    with SessionLocal() as db:  # no workspace set
        assert db.execute(select(Project)).all() == []
        assert db.execute(select(SpecVersion)).all() == []
        assert db.execute(select(ToolRun)).all() == []


def test_rls_scopes_queries_and_blocks_foreign_writes(make_user):
    a, b = make_user("A"), make_user("B")
    wa, wb = a.channel(), b.channel()
    pa = a.out(wa, "core.project_create", {"slug": "math", "name": "A수학"})["output"]
    b.out(wb, "core.project_create", {"slug": "math", "name": "B수학"})
    ids = {w["slug"]: w["id"] for w in a.get("/auth/me").json()["workspaces"]}
    ids_b = {w["slug"]: w["id"] for w in b.get("/auth/me").json()["workspaces"]}

    with SessionLocal() as db:
        set_tenant(db, uuid.UUID(ids_b[wb]))
        names = [p.name for p in db.execute(select(Project)).scalars()]
        assert names == ["B수학"]
        # even a raw query with A's id returns nothing
        assert db.execute(text("select count(*) from projects where id = :i"), {"i": pa["id"]}).scalar() == 0
        # and writing a row for A's workspace is rejected by the policy
        with pytest.raises(DBAPIError):
            db.execute(text("insert into tool_runs (id, workspace_id, via, tool, input, status, note, created_at) "
                            "values (gen_random_uuid(), :w, 'api', 'x', '{}', 'done', '', now())"), {"w": ids[wa]})
            db.flush()
        db.rollback()


def test_roles_limit_tools(make_user):
    t, s = make_user("강사"), make_user("학생")
    w = t.channel()
    t.out(w, "core.member_add", {"email": s.email, "role": "student"})
    # student sees the workspace but cannot edit specs or list members
    assert s.out(w, "core.workspace_get")["output"]["role"] == "student"
    r = s.tool(w, "core.project_create", {"slug": "x1", "name": "x"}, ok=False)
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    assert s.tool(w, "core.member_list", ok=False).status_code == 403
    # a teacher-role member cannot add another teacher (owner only)
    t2 = make_user("강사2")
    t.out(w, "core.member_add", {"email": t2.email, "role": "assistant"})
    t3 = make_user("강사3")
    assert t2.tool(w, "core.member_add", {"email": t3.email, "role": "teacher"}, ok=False).status_code == 403


def test_rls_covers_files(make_user):
    import io

    from studio.models import StoredFile

    a, b = make_user("A"), make_user("B")
    wa, wb = a.channel(), b.channel()
    r = a.client.post(f"/w/{wa}/files", headers=a.h, files={"file": ("a.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf")})
    assert r.status_code == 200, r.text
    fid = r.json()["id"]
    ids_b = {w["slug"]: w["id"] for w in b.get("/auth/me").json()["workspaces"]}
    with SessionLocal() as db:
        assert db.execute(select(StoredFile)).all() == []  # fails closed
        set_tenant(db, uuid.UUID(ids_b[wb]))
        assert db.execute(text("select count(*) from files where id = :i"), {"i": fid}).scalar() == 0
    assert b.get(f"/w/{wb}/files/{fid}").status_code == 404


def test_rls_covers_flow_runs(make_user):
    from studio.models import FlowRun

    a, b = make_user("A"), make_user("B")
    wa, wb = a.channel(), b.channel()
    p = a.out(wa, "core.project_create", {"slug": "mm", "name": "m"})["output"]
    a.out(wa, "core.spec_patch", {"project_id": p["id"], "base_rev": 1, "ops": [{"op": "add", "path": "/flows/-", "value": {
        "id": "f", "name": "f", "trigger": {"kind": "manual"}, "steps": []}}]})
    a.out(wa, "flow.run", {"project_id": p["id"], "flow_id": "f"})
    assert len(a.out(wa, "flow.runs")["output"]["runs"]) == 1
    assert b.out(wb, "flow.runs")["output"]["runs"] == []
    with SessionLocal() as db:
        assert db.execute(select(FlowRun)).all() == []
