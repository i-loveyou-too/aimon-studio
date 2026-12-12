"""Demo channel for the ported AIMON screens, built the way a teacher would: STUDIO sign-ups, a channel, the students
module, student profiles linked to logins — then the AIMON 2.x demo data (seed_v2 + seed_mock, carried over as-is)
written through the records session.

    cd api && ../.venv/bin/python -m studio.aimon.demo            # channel `aimon-demo`
    ../.venv/bin/python -m studio.aimon.demo --ws other-slug

Logins (password `password123`): teacher@aimon.demo (림쌤, owner) · suah@aimon.demo (김수아, phone 010-1111-2222)
· parent@aimon.demo (김수아 학부모) · juri@aimon.demo (김주리, phone 010-2222-3333). Safe to run twice.
"""

from __future__ import annotations

import argparse

from fastapi.testclient import TestClient
from sqlalchemy import select

PW = "password123"
PEOPLE = [("teacher", "림쌤"), ("suah", "김수아"), ("parent", "김수아 학부모"), ("juri", "김주리")]
STUDENTS = [("김수아", "고3", "01011112222", "suah", "parent"), ("김주리", "재수", "01022223333", "juri", None)]


def _login(c: TestClient, key: str, name: str) -> dict:
    email = f"{key}@aimon.demo"
    r = c.post("/auth/login", json={"email": email, "password": PW})
    if r.status_code != 200:
        r = c.post("/auth/signup", json={"email": email, "name": name, "password": PW})
    r.raise_for_status()
    c.cookies.clear()
    return {"h": {"Authorization": f"Bearer {r.json()['token']}"}, "id": r.json()["me"]["id"]}


def build(c: TestClient, ws: str) -> dict:
    ppl = {k: _login(c, k, n) for k, n in PEOPLE}
    t = ppl["teacher"]["h"]

    def tool(name, inp):
        r = c.post(f"/w/{ws}/tools/{name}", json={"input": inp, "approved": True}, headers=t)
        if r.status_code != 200:
            raise RuntimeError(f"{name}: {r.text}")
        return r.json()["results"][0]["output"]

    if c.post(f"/w/{ws}/tools/core.workspace_get", json={"input": {}}, headers=t).status_code != 200:
        c.post("/workspaces", json={"slug": ws, "name": "상승수학"}, headers=t).raise_for_status()
    for m in ("students", "class", "aimon"):
        c.post(f"/w/{ws}/tools/core.module_install", json={"input": {"module_id": m}}, headers=t)
    for k, role in (("suah", "student"), ("juri", "student"), ("parent", "parent")):
        c.post(f"/w/{ws}/tools/core.member_add", json={"input": {"email": f"{k}@aimon.demo", "role": role}}, headers=t)
    have = {s["name"]: s for s in tool("students.student_list", {}).get("items", [])}
    out = {}
    for name, grade, phone, login, parent in STUDENTS:
        s = have.get(name) or tool("students.student_create", {"name": name, "grade": grade, "phone": phone})
        tool("students.link_account", {"id": s["id"], "account_id": ppl[login]["id"], "as": "student"})
        if parent:
            tool("students.link_account", {"id": s["id"], "account_id": ppl[parent]["id"], "as": "parent"})
        out[name] = s["id"]
    return out


def seed_legacy(ws: str) -> None:
    from ..db import SessionLocal, set_tenant
    from ..models import Membership, Workspace
    from ..modules.registry import ToolContext
    from . import orm
    from .legacy.models import Student
    from .legacy.seeds import seed_class_demo, seed_mock, seed_v2

    db = SessionLocal()
    try:
        w = db.execute(select(Workspace).where(Workspace.slug == ws)).scalar_one()
        set_tenant(db, w.id, w.owner_id)
        owner = db.execute(select(Membership).where(Membership.workspace_id == w.id,
                                                    Membership.role == "owner")).scalars().first()
        ctx = ToolContext(db=db, workspace_id=w.id, actor_id=owner.account_id, role="owner", via="system")
        s = orm.Session(ctx)
        s.path = "/seed"
        for st in s.query(Student).order_by(Student.id).all():
            if st.name == "김수아":
                seed_v2.seed_student(s, st)
                seed_mock.seed(s, st)
        seed_class_demo.seed(s)
        s.flush()
        db.commit()
    finally:
        db.close()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ws", default="aimon-demo")
    a = ap.parse_args()
    from ..main import app

    ids = build(TestClient(app), a.ws)
    seed_legacy(a.ws)
    print(f"채널 {a.ws}: 학생 {ids}. 로그인 비밀번호 {PW}")


if __name__ == "__main__":
    main()
