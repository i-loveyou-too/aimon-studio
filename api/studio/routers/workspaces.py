from __future__ import annotations

import re
import secrets

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import current_account
from ..db import get_db, set_tenant
from ..models import Account, Membership, Workspace

router = APIRouter(tags=["workspaces"])
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{2,39}$")
RESERVED = {"api", "app", "www", "admin", "studio", "auth", "public", "registry", "me", "new", "login", "signup"}


def unique_slug(db: Session, base: str) -> str:
    base = re.sub(r"[^a-z0-9-]", "-", base.lower()).strip("-")[:30] or "space"
    slug = base
    while db.execute(select(Workspace.id).where(Workspace.slug == slug)).first():
        slug = f"{base}-{secrets.token_hex(2)}"
    return slug


class WorkspaceIn(BaseModel):
    slug: str
    name: str = Field(min_length=1, max_length=80)


@router.post("/workspaces")
def create_workspace(d: WorkspaceIn, db: Session = Depends(get_db), acc: Account = Depends(current_account)):
    slug = d.slug.strip().lower()
    if not SLUG.match(slug) or slug in RESERVED:
        raise HTTPException(422, "주소는 영문 소문자·숫자·- 3~40자로 정해 주세요.")
    if db.execute(select(Workspace.id).where(Workspace.slug == slug)).first():
        raise HTTPException(409, "이미 쓰는 주소예요.")
    ws = Workspace(slug=slug, name=d.name.strip(), kind="channel", owner_id=acc.id)
    db.add(ws)
    db.flush()
    set_tenant(db, ws.id, acc.id)
    db.add(Membership(workspace_id=ws.id, account_id=acc.id, role="owner"))
    db.commit()
    return {"id": str(ws.id), "slug": ws.slug, "name": ws.name, "kind": ws.kind, "role": "owner"}
