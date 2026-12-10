def test_signup_login_me_logout(client, make_user):
    u = make_user("윤지")
    me = u.get("/auth/me").json()
    assert me["email"] == u.email
    assert [w["kind"] for w in me["workspaces"]] == ["personal"]  # everyone gets a personal space

    assert client.post("/auth/signup", json={"email": u.email, "name": "x", "password": "password123"}).status_code == 409
    assert client.post("/auth/login", json={"email": u.email, "password": "wrongpass"}).status_code == 401
    r = client.post("/auth/login", json={"email": u.email.upper(), "password": "password123"})
    assert r.status_code == 200
    tok = r.json()["token"]
    client.cookies.clear()
    h = {"Authorization": f"Bearer {tok}"}
    assert client.post("/auth/logout", headers=h).status_code == 200
    assert client.get("/auth/me", headers=h).status_code == 401


def test_requires_login(client):
    assert client.get("/auth/me").status_code == 401
    assert client.post("/w/any/tools/core.workspace_get", json={}).status_code == 401
    assert client.get("/auth/me", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_password_is_hashed(make_user):
    from sqlalchemy import select

    from studio.db import SessionLocal
    from studio.models import Account

    u = make_user()
    with SessionLocal() as db:
        acc = db.execute(select(Account).where(Account.email == u.email)).scalar_one()
        assert acc.password_hash.startswith("scrypt$") and "password123" not in acc.password_hash
