"""Request context for the AIMON 2.x compatibility API (`/v2/...`).

Who: the STUDIO session (same cookie as every STUDIO screen). Where: the workspace in the `studio_ws` cookie
(set when the person opens the AIMON screens from STUDIO), or their only workspace. What they may reach is decided
here by path, because the 2.x routers left most of that to the network edge:

- /v2/admin/*, /v2/class/*                    staff (owner · teacher · assistant)
- /v2/students/{n}/*                          staff, the student linked to profile n, or that student's parent
- /v2/parent/{ws.token}/*                     anyone holding the link (no login), see parent_link()

Every request gets one orm.Session over the workspace's records. A request that changes records is logged as a
STUDIO tool run (`aimon.<endpoint>`) whose undo restores every record it touched, like any other tool.
"""

from __future__ import annotations

import re
from typing import Iterator, Optional
from uuid import uuid4

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session as DbSession

from ..auth import _token
from ..db import get_db as studio_db, set_tenant
from ..models import Account, AuthSession, Membership, Record, ToolRun, Workspace, now_utc
from ..modules.registry import ToolContext
from ..security import token_hash
from . import orm

WS_COOKIE = "studio_ws"
STAFF = ("owner", "teacher", "assistant")


def _account(request: Request, db: DbSession) -> Optional[Account]:
    tok = _token(request)
    if not tok:
        return None
    s = db.execute(select(AuthSession).where(AuthSession.token_hash == token_hash(tok))).scalar_one_or_none()
    if s is None or s.revoked_at is not None or s.expires_at <= now_utc():
        return None
    acc = db.get(Account, s.account_id)
    if acc is not None:
        db.info["account_id"] = acc.id
        set_tenant(db, None, acc.id)
    return acc


def _workspace(request: Request, db: DbSession, acc: Account):
    slug = request.headers.get("x-studio-ws") or request.cookies.get(WS_COOKIE)
    q = select(Workspace, Membership).join(Membership, Membership.workspace_id == Workspace.id).where(
        Membership.account_id == acc.id)
    rows = db.execute(q).all()
    if slug:
        rows = [r for r in rows if r[0].slug == slug]
    elif len(rows) > 1:
        rows = [r for r in rows if r[0].kind == "channel"][:1] or rows[:1]
    if not rows:
        raise HTTPException(status_code=401, detail="이 화면을 쓸 채널이 없어요. STUDIO에서 채널을 열어 주세요.")
    return rows[0]


def _students_of(db: DbSession, ws_id, acc_id, role: str) -> list:
    rows = db.execute(select(Record).where(Record.workspace_id == ws_id, Record.module_id == "students",
                                           Record.kind == "student", Record.deleted_at.is_(None))).scalars()
    me = str(acc_id)
    if role == "student":
        return [r.n for r in rows if r.data.get("account_id") == me]
    return [r.n for r in rows if me in (r.data.get("parent_account_ids") or [])]


PARENT_RX = re.compile(r"^/v2/parent/([a-z0-9][a-z0-9-]{1,39})\.([A-Za-z0-9_-]{16,})")


def _authorize(path: str, role: str, mine: list) -> None:
    if path.startswith(("/v2/admin/", "/v2/class/")) or path == "/v2/admin":
        if role not in STAFF:
            raise HTTPException(status_code=403, detail="선생님만 쓸 수 있어요.")
        return
    m = re.match(r"^/v2/students/(\d+)(/|$)", path)
    if m and role not in STAFF and int(m.group(1)) not in mine:
        raise HTTPException(status_code=403, detail="볼 수 없는 학생이에요.")
    if re.match(r"^/v2/(lessons|assignments|submissions)/", path) and role not in STAFF and not mine:
        raise HTTPException(status_code=403, detail="권한이 없어요.")


def open_session(request: Request, db: DbSession) -> orm.Session:
    path = request.url.path
    pm = PARENT_RX.match(path)
    if pm:  # parent link: workspace from the token itself, no login
        ws = db.execute(select(Workspace).where(Workspace.slug == pm.group(1))).scalar_one_or_none()
        if ws is None:
            raise HTTPException(status_code=404, detail="링크가 만료됐거나 잘못됐어요.")
        set_tenant(db, ws.id, None)
        ctx = ToolContext(db=db, workspace_id=ws.id, actor_id=None, role="parent_link", via="api")
        s = orm.Session(ctx)
        s.path = path
        s.role, s.student_n, s.mine, s.actor_name, s.ws = "parent_link", None, [], "", ws
        return s
    acc = _account(request, db)
    if acc is None:
        raise HTTPException(status_code=401, detail="로그인이 필요해요.")
    ws, mem = _workspace(request, db, acc)
    set_tenant(db, ws.id, acc.id)
    mine = _students_of(db, ws.id, acc.id, mem.role) if mem.role in ("student", "parent") else []
    _authorize(path, mem.role, mine)
    ctx = ToolContext(db=db, workspace_id=ws.id, actor_id=acc.id, role=mem.role, via="ui")
    ctx.run_id = uuid4()
    s = orm.Session(ctx)
    s.path = path
    s.role, s.mine, s.actor_name, s.ws = mem.role, mine, acc.name, ws
    s.student_n = mine[0] if mem.role == "student" and mine else None
    s.request_name = ""
    return s


def log_run(s: orm.Session, name: str, request: Optional[Request]) -> None:
    """Record the request as a tool run whose undo puts every touched record back."""
    if not s.touched or s.ctx.actor_id is None:
        return
    items = [{"record_id": str(rid), "version": v} for rid, v in s.touched.items()]
    path = request.url.path if request is not None else ""
    s.db.add(ToolRun(id=s.ctx.run_id, workspace_id=s.ctx.workspace_id, actor_id=s.ctx.actor_id, via="ui",
                     tool=f"aimon.{name}"[:80], input={"path": path, "method": request.method if request else ""},
                     output={"records": len(items)}, status="done",
                     undo={"tool": "aimon.restore", "input": {"items": items}}))
    s.touched = {}
    s.ctx.run_id = uuid4()


def _commit(s: orm.Session, request: Optional[Request]) -> None:
    orm.Session.flush(s)
    log_run(s, getattr(s, "request_name", "") or _name(request), request)
    s.db.commit()


def _name(request: Optional[Request]) -> str:
    if request is None:
        return "request"
    ep = request.scope.get("endpoint")
    return getattr(ep, "__name__", "") or request.url.path.strip("/").replace("/", ".")


def get_db(request: Request, db: DbSession = Depends(studio_db)) -> Iterator[orm.Session]:
    s = open_session(request, db)
    s.commit = lambda: _commit(s, request)  # the legacy code calls db.commit(): flush, log, commit for real
    try:
        yield s
        if s.pending or s.touched or any(o._dirty for o in s.ident.values()):
            _commit(s, request)
    except Exception:
        db.rollback()
        raise
