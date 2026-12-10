from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import COOKIE, current_account, issue_session
from ..config import settings
from ..db import get_db, set_tenant
from ..models import Account, AuthSession, Membership, Workspace, now_utc
from ..security import hash_password, verify_password
from .workspaces import unique_slug

router = APIRouter(prefix="/auth", tags=["auth"])
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class SignupIn(BaseModel):
    email: str
    name: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=8, max_length=200)


class LoginIn(BaseModel):
    email: str
    password: str


def _set_cookie(resp: Response, token: str) -> None:
    resp.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=settings.is_prod,
                    max_age=settings.session_days * 86400, path="/")


def me_out(db: Session, acc: Account) -> dict:
    rows = db.execute(
        select(Membership, Workspace).join(Workspace, Workspace.id == Membership.workspace_id)
        .where(Membership.account_id == acc.id).order_by(Workspace.created_at)
    ).all()
    return {"id": str(acc.id), "email": acc.email, "name": acc.name,
            "workspaces": [{"id": str(w.id), "slug": w.slug, "name": w.name, "kind": w.kind, "role": m.role} for m, w in rows]}


@router.post("/signup")
def signup(d: SignupIn, resp: Response, db: Session = Depends(get_db)):
    email = d.email.strip().lower()
    if not EMAIL.match(email):
        raise HTTPException(422, "이메일 형식이 아니에요.")
    if db.execute(select(Account).where(Account.email == email)).scalar_one_or_none():
        raise HTTPException(409, "이미 가입한 이메일이에요.")
    acc = Account(email=email, name=d.name.strip(), password_hash=hash_password(d.password))
    db.add(acc)
    db.flush()
    set_tenant(db, None, acc.id)
    # everyone gets a personal space (student Studio = same engine, own workspace)
    ws = Workspace(slug=unique_slug(db, "me-" + email.split("@")[0]), name=f"{acc.name}의 공간", kind="personal", owner_id=acc.id)
    db.add(ws)
    db.flush()
    db.add(Membership(workspace_id=ws.id, account_id=acc.id, role="owner"))
    token = issue_session(db, acc)
    db.commit()
    _set_cookie(resp, token)
    return {"token": token, "me": me_out(db, acc)}


@router.post("/login")
def login(d: LoginIn, resp: Response, db: Session = Depends(get_db)):
    acc = db.execute(select(Account).where(Account.email == d.email.strip().lower())).scalar_one_or_none()
    if acc is None or not verify_password(d.password, acc.password_hash):
        raise HTTPException(401, "이메일 또는 비밀번호가 맞지 않아요.")
    token = issue_session(db, acc)
    db.commit()
    set_tenant(db, None, acc.id)
    _set_cookie(resp, token)
    return {"token": token, "me": me_out(db, acc)}


@router.post("/logout")
def logout(resp: Response, request: Request, db: Session = Depends(get_db), acc: Account = Depends(current_account)):
    s = db.get(AuthSession, db.info["session_id"])
    s.revoked_at = now_utc()
    db.commit()
    resp.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(db: Session = Depends(get_db), acc: Account = Depends(current_account)):
    return me_out(db, acc)
