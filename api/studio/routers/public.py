"""Published systems: one app serves every channel by reading its published spec."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db, set_tenant
from ..models import Project, SpecVersion, Workspace

router = APIRouter(prefix="/public", tags=["public"])


@router.get("/{ws_slug}")
def channel_home(ws_slug: str, db: Session = Depends(get_db)):
    """A channel's front door: its published systems (only those with public pages)."""
    ws = db.execute(select(Workspace).where(Workspace.slug == ws_slug, Workspace.kind == "channel")).scalar_one_or_none()
    if ws is None:
        raise HTTPException(404, "없는 채널이에요.")
    set_tenant(db, ws.id)
    out = []
    for p in db.execute(select(Project).where(Project.workspace_id == ws.id, Project.published_rev.is_not(None),
                                              Project.archived_at.is_(None)).order_by(Project.created_at)).scalars():
        v = db.execute(select(SpecVersion).where(SpecVersion.project_id == p.id, SpecVersion.rev == p.published_rev)).scalar_one()
        pages = [pg["title"] for pg in v.spec.get("pages", []) if pg.get("audience") == "public"]
        if pages:
            out.append({"slug": p.slug, "name": p.name, "description": v.spec.get("meta", {}).get("description", ""), "pages": pages})
    return {"workspace": {"slug": ws.slug, "name": ws.name}, "projects": out}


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


@router.get("/{ws_slug}/report/{token}")
def shared_report(ws_slug: str, token: str, db: Session = Depends(get_db)):
    """A report the teacher shared by link (report.publish). Only the report itself, never other records."""
    from ..models import Record

    ws = db.execute(select(Workspace).where(Workspace.slug == ws_slug)).scalar_one_or_none()
    if ws is None or len(token) < 16:
        raise HTTPException(404, "리포트가 없어요.")
    set_tenant(db, ws.id)
    r = db.execute(select(Record).where(Record.workspace_id == ws.id, Record.module_id == "report", Record.kind == "report",
                                        Record.deleted_at.is_(None), Record.data["share_token"].astext == token)).scalar_one_or_none()
    if r is None or not r.data.get("published_at"):
        raise HTTPException(404, "리포트가 없어요.")
    st = db.get(Record, r.subject_id) if r.subject_id else None
    d = {k: v for k, v in r.data.items() if k != "share_token"}
    return {"workspace": {"slug": ws.slug, "name": ws.name}, "student": {"name": st.data.get("name") if st else ""},
            "report": {"id": str(r.id), **d}}
