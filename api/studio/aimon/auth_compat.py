"""The login endpoints the AIMON 2.x screens call, answered with STUDIO accounts and sessions.

- POST /aimon/enter            from STUDIO: pick the workspace for the AIMON screens, get what the 2.x screens keep
                               in localStorage (`mathcheck-student` / `mathcheck-admin`)
- POST /auth/student-login     2.x phone login: the student profile with that phone in the chosen workspace, signed
                               in as the STUDIO account linked to it (a profile with no linked account cannot log in)
- POST /auth/admin-login       2.x teacher login: username = STUDIO email, password = STUDIO password, staff only
- GET  /student/auth/me, POST /student/auth/logout, POST /auth/admin-logout
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from ..auth import COOKIE, _token, issue_session
from ..config import settings
from ..db import get_db, set_tenant
from ..models import Account, AuthSession, Membership, Record, Workspace, now_utc
from ..security import token_hash, verify_password
from .deps import STAFF, WS_COOKIE, _account
from .legacy.student_auth import normalize_phone

router = APIRouter(tags=["aimon-auth"])


def _cookies(resp: Response, ws_slug: str, token: Optional[str] = None) -> None:
    age = settings.session_days * 86400
    resp.set_cookie(WS_COOKIE, ws_slug, httponly=False, samesite="lax", secure=settings.is_prod, max_age=age, path="/")
    if token:
        resp.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=settings.is_prod, max_age=age, path="/")


def _ws_by_slug(db: DbSession, slug: Optional[str]) -> Optional[Workspace]:
    if not slug:
        return None
    return db.execute(select(Workspace).where(Workspace.slug == slug)).scalar_one_or_none()


def _student_rec(db: DbSession, ws_id, account_id) -> Optional[Record]:
    set_tenant(db, ws_id, account_id)
    rows = db.execute(select(Record).where(Record.workspace_id == ws_id, Record.module_id == "students",
                                           Record.kind == "student", Record.deleted_at.is_(None))).scalars()
    me = str(account_id)
    for r in rows:
        if r.data.get("account_id") == me:
            return r
    return None


def _student_out(r: Record) -> dict:
    return {"id": r.n, "name": r.data.get("name", ""), "grade": r.data.get("grade", "") or ""}


class EnterIn(BaseModel):
    ws: str


@router.post("/aimon/enter")
def enter(d: EnterIn, request: Request, resp: Response, db: DbSession = Depends(get_db)):
    acc = _account(request, db)
    if acc is None:
        raise HTTPException(401, "로그인이 필요해요.")
    ws = _ws_by_slug(db, d.ws)
    m = ws and db.execute(select(Membership).where(Membership.workspace_id == ws.id,
                                                   Membership.account_id == acc.id)).scalar_one_or_none()
    if not m:
        raise HTTPException(403, "이 채널의 구성원이 아니에요.")
    _cookies(resp, ws.slug)
    out = {"ws": ws.slug, "role": m.role, "student": None, "admin": None, "next": "/v2"}
    if m.role in STAFF:
        out["admin"], out["next"] = {"id": 1, "username": acc.name, "isLoggedIn": True}, "/v2/teacher"
    elif m.role == "student":
        r = _student_rec(db, ws.id, acc.id)
        if r is None:
            raise HTTPException(404, "이 계정에 연결된 학생 프로필이 없어요. 선생님께 연결을 부탁해 주세요.")
        out["student"] = _student_out(r)
    else:  # parent: the 2.x parent screen is the shared link
        raise HTTPException(400, "학부모는 선생님이 보내 준 리포트 링크로 볼 수 있어요.")
    return out


@router.post("/aimon/channel/{slug}")
def choose_channel(slug: str, resp: Response, db: DbSession = Depends(get_db)):
    """Before the 2.x phone login: remember which academy (workspace) the login page is for. No login needed."""
    ws = _ws_by_slug(db, slug)
    if ws is None:
        raise HTTPException(404, "학원 주소를 찾을 수 없어요.")
    _cookies(resp, ws.slug)
    return {"ws": ws.slug, "name": ws.name}


class PhoneIn(BaseModel):
    phone: str
    ws: Optional[str] = None


@router.post("/auth/student-login")
def student_login(d: PhoneIn, request: Request, resp: Response, db: DbSession = Depends(get_db)):
    ws = _ws_by_slug(db, d.ws or request.cookies.get(WS_COOKIE))
    if ws is None:
        raise HTTPException(400, "학원 주소로 들어와 주세요. (STUDIO 채널에서 'AIMON 화면' 열기)")
    want = normalize_phone(d.phone)
    if len(want) < 8:
        raise HTTPException(404, "Student not found")
    set_tenant(db, ws.id, None)
    rows = db.execute(select(Record).where(Record.workspace_id == ws.id, Record.module_id == "students",
                                           Record.kind == "student", Record.deleted_at.is_(None))).scalars().all()
    hits = [r for r in rows if normalize_phone(r.data.get("phone", "")) == want]
    if not hits:
        raise HTTPException(404, "Student not found")
    r = hits[0]
    if r.data.get("status") in ("퇴원", "left"):
        raise HTTPException(403, "퇴원 처리된 계정이에요. 다시 다니게 되면 선생님께 말씀해 주세요.")
    acc_id = r.data.get("account_id")
    acc = db.get(Account, acc_id) if acc_id else None
    if acc is None:
        raise HTTPException(403, "로그인 계정이 아직 연결되지 않았어요. 선생님께 말씀해 주세요.")
    token = issue_session(db, acc)
    db.commit()
    _cookies(resp, ws.slug, token)
    return _student_out(r)


@router.get("/student/auth/me")
def student_me(request: Request, db: DbSession = Depends(get_db)):
    acc = _account(request, db)
    ws = _ws_by_slug(db, request.cookies.get(WS_COOKIE))
    r = acc and ws and _student_rec(db, ws.id, acc.id)
    if not r:
        raise HTTPException(401, "Student session required.")
    return _student_out(r)


def _logout(request: Request, resp: Response, db: DbSession) -> dict:
    tok = _token(request)
    if tok:
        s = db.execute(select(AuthSession).where(AuthSession.token_hash == token_hash(tok))).scalar_one_or_none()
        if s is not None and s.revoked_at is None:
            s.revoked_at = now_utc()
            db.commit()
    resp.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@router.post("/student/auth/logout")
def student_logout(request: Request, resp: Response, db: DbSession = Depends(get_db)):
    return _logout(request, resp, db)


class AdminIn(BaseModel):
    username: str
    password: str


@router.post("/auth/admin-login")
def admin_login(d: AdminIn, request: Request, resp: Response, db: DbSession = Depends(get_db)):
    acc = db.execute(select(Account).where(Account.email == d.username.strip().lower())).scalar_one_or_none()
    if acc is None or not verify_password(d.password, acc.password_hash):
        raise HTTPException(401, "아이디(이메일) 또는 비밀번호가 맞지 않아요.")
    set_tenant(db, None, acc.id)
    rows = db.execute(select(Workspace, Membership).join(Membership, Membership.workspace_id == Workspace.id)
                      .where(Membership.account_id == acc.id).order_by(Workspace.created_at)).all()
    staff = [(w, m) for w, m in rows if m.role in STAFF]
    want = request.cookies.get(WS_COOKIE)
    pick = [x for x in staff if x[0].slug == want] or [x for x in staff if x[0].kind == "channel"] or staff
    if not pick:
        raise HTTPException(403, "선생님 권한이 있는 채널이 없어요.")
    token = issue_session(db, acc)
    db.commit()
    _cookies(resp, pick[0][0].slug, token)
    return {"id": 1, "username": acc.name}


@router.post("/auth/admin-logout")
def admin_logout(request: Request, resp: Response, db: DbSession = Depends(get_db)):
    return _logout(request, resp, db)
