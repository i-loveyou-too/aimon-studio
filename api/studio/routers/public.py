"""Published systems: one app serves every channel by reading its published spec."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db, set_tenant
from ..models import Project, SpecVersion, Workspace

router = APIRouter(prefix="/public", tags=["public"])


@router.get("/{ws_slug}/{project_slug}")
def published(ws_slug: str, project_slug: str, db: Session = Depends(get_db)):
    ws = db.execute(select(Workspace).where(Workspace.slug == ws_slug)).scalar_one_or_none()
    if ws is None:
        raise HTTPException(404, "없는 채널이에요.")
    set_tenant(db, ws.id)
    p = db.execute(select(Project).where(Project.workspace_id == ws.id, Project.slug == project_slug)).scalar_one_or_none()
    if p is None or p.published_rev is None or p.archived_at is not None:
        raise HTTPException(404, "게시된 페이지가 없어요.")
    v = db.execute(select(SpecVersion).where(SpecVersion.project_id == p.id, SpecVersion.rev == p.published_rev)).scalar_one()
    spec = dict(v.spec)
    spec["pages"] = [pg for pg in spec.get("pages", []) if pg.get("audience") == "public"]
    spec["flows"] = []  # never expose automation rules publicly
    return {"workspace": {"slug": ws.slug, "name": ws.name}, "project": {"slug": p.slug, "name": p.name},
            "rev": v.rev, "spec": spec}
