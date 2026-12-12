"""Student identity for the ported 2.x code: the STUDIO account linked to a student profile in this workspace."""

import re

from fastapi import HTTPException, Request

from . import models


def normalize_phone(phone: str) -> str:
    return re.sub(r"\D", "", phone or "")


def get_current_student_from_cookie(db, request: Request, *, touch: bool = True) -> models.Student:
    sid = getattr(db, "student_n", None)
    st = db.get(models.Student, sid) if sid else None
    if st is None:
        raise HTTPException(status_code=401, detail="Student session required.")
    return st
