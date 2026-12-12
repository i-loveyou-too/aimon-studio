"""Staff identity for the ported 2.x code (STUDIO owner/teacher/assistant)."""

from fastapi import Depends, HTTPException, Request

from . import models
from .database import get_db


def get_current_admin_from_cookie(db, request: Request) -> models.Admin:
    if getattr(db, "role", None) not in ("owner", "teacher", "assistant"):
        raise HTTPException(status_code=401, detail="Admin session required.")
    return models.Admin(1, getattr(db, "actor_name", "") or "teacher")


def require_admin(request: Request, db=Depends(get_db)) -> models.Admin:
    return get_current_admin_from_cookie(db, request)
