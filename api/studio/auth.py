"""Authentication (opaque bearer/cookie sessions) and workspace context resolution."""

from __future__ import annotations

from datetime import timedelta
from typing import Optional

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db, set_tenant
from .models import Account, AuthSession, Membership, Workspace, now_utc
from .modules.registry import ToolContext
from .security import new_token, token_hash

COOKIE = "studio_session"


def issue_session(db: Session, account: Account) -> str:
    token = new_token()
    db.add(AuthSession(account_id=account.id, token_hash=token_hash(token),
                       expires_at=now_utc() + timedelta(days=settings.session_days)))
    return token


def _token(request: Request) -> Optional[str]:
    h = request.headers.get("authorization", "")
    if h.lower().startswith("bearer "):
        return h[7:].strip()
    return request.cookies.get(COOKIE)


def current_account(request: Request, db: Session = Depends(get_db)) -> Account:
    tok = _token(request)
    if not tok:
        raise HTTPException(401, "로그인이 필요해요.")
    s = db.execute(select(AuthSession).where(AuthSession.token_hash == token_hash(tok))).scalar_one_or_none()
    if s is None or s.revoked_at is not None or s.expires_at <= now_utc():
        raise HTTPException(401, "로그인이 만료됐어요.")
    acc = db.get(Account, s.account_id)
    if acc is None:
        raise HTTPException(401, "계정이 없어요.")
    db.info["account_id"] = acc.id
    db.info["session_id"] = s.id
    set_tenant(db, None, acc.id)
    return acc


def workspace_ctx(slug: str, request: Request, db: Session = Depends(get_db),
                  account: Account = Depends(current_account)) -> ToolContext:
    ws = db.execute(select(Workspace).where(Workspace.slug == slug)).scalar_one_or_none()
    if ws is None:
        raise HTTPException(404, "워크스페이스가 없어요.")
    m = db.execute(select(Membership).where(Membership.workspace_id == ws.id,
                                            Membership.account_id == account.id)).scalar_one_or_none()
    if m is None:
        raise HTTPException(404, "워크스페이스가 없어요.")  # do not reveal existence
    set_tenant(db, ws.id, account.id)
    via = request.headers.get("x-studio-via", "ui")
    if via not in ("ui", "api"):
        via = "api"  # agent/flow contexts are created server-side only
    return ToolContext(db=db, workspace_id=ws.id, actor_id=account.id, role=m.role, via=via)
