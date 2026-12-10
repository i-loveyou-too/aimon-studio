from __future__ import annotations

import os
import uuid

os.environ.setdefault("STUDIO_DATABASE_URL", "postgresql+psycopg://studio:studio@localhost:5432/studio_test")

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture(scope="session", autouse=True)
def database():
    url = os.environ["STUDIO_DATABASE_URL"]
    eng = create_engine(url)
    with eng.begin() as c:
        c.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"))
    eng.dispose()
    cfg = Config(os.path.join(HERE, "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(HERE, "migrations"))
    cfg.attributes["url"] = url
    command.upgrade(cfg, "head")
    yield


@pytest.fixture()
def client():
    from studio.main import app

    return TestClient(app)


class User:
    def __init__(self, client: TestClient, name: str):
        self.client = client
        self.email = f"{name}-{uuid.uuid4().hex[:8]}@test.kr"
        r = client.post("/auth/signup", json={"email": self.email, "name": name, "password": "password123"})
        assert r.status_code == 200, r.text
        self.token = r.json()["token"]
        self.me = r.json()["me"]
        self.id = self.me["id"]
        client.cookies.clear()

    @property
    def h(self):
        return {"Authorization": f"Bearer {self.token}"}

    def get(self, path, **kw):
        return self.client.get(path, headers=self.h, **kw)

    def post(self, path, json=None, **kw):
        return self.client.post(path, json=json, headers=self.h, **kw)

    def tool(self, ws, name, input=None, *, approved=False, preview=False, ok=True):
        r = self.post(f"/w/{ws}/tools/{name}", {"input": input or {}, "approved": approved, "preview": preview})
        if ok:
            assert r.status_code == 200, r.text
        return r

    def out(self, ws, name, input=None, **kw):
        r = self.tool(ws, name, input, **kw)
        return r.json()["results"][0]

    def channel(self, slug=None):
        slug = slug or f"ch-{uuid.uuid4().hex[:8]}"
        r = self.post("/workspaces", {"slug": slug, "name": "테스트 채널"})
        assert r.status_code == 200, r.text
        return slug


@pytest.fixture()
def make_user(client):
    return lambda name="강사": User(client, name)
