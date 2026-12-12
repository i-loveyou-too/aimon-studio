"""Textbook helpers shared by the textbook, homework and FIX/PATCH routes (no imports from v2*)."""

import json
from typing import List, Optional

from fastapi import HTTPException
from pydantic import BaseModel
from ..orm import Session

from .models_textbook import AssignmentTextbook, Textbook
from .models_v2 import Assignment


class Unit(BaseModel):
    name: str
    page_from: Optional[int] = None
    page_to: Optional[int] = None


def parse_units(raw: Optional[str]) -> List[Unit]:
    if not raw:
        return []
    try:
        return [Unit(**u) for u in json.loads(raw)]
    except (ValueError, TypeError):
        return []


def pages_text(page_from: Optional[int], page_to: Optional[int]) -> Optional[str]:
    if page_from and page_to and page_to != page_from:
        return f"{page_from}–{page_to}쪽"
    if page_from or page_to:
        return f"{page_from or page_to}쪽"
    return None


def short_name(t: Textbook) -> str:
    return (t.short_title or t.title).strip()


def range_label(ref: AssignmentTextbook) -> str:
    """'수능특강 수학Ⅰ, 지수, 42–51쪽, 12–30번'"""
    parts = [ref.textbook.title if ref.textbook else "교재", ref.unit, pages_text(ref.page_from, ref.page_to), ref.problems]
    return ", ".join(p for p in parts if p)


def textbook_fields(a: Assignment) -> dict:
    ref = getattr(a, "textbook_ref", None)
    if ref is None:
        return {}
    return {
        "textbook_id": ref.textbook_id,
        "textbook_label": range_label(ref),
        "textbook_range": {"unit": ref.unit, "page_from": ref.page_from, "page_to": ref.page_to, "problems": ref.problems},
    }


class TextbookRange(BaseModel):
    textbook_id: int
    unit: Optional[str] = None
    page_from: Optional[int] = None
    page_to: Optional[int] = None
    problems: Optional[str] = None


def check_range(db: Session, r: TextbookRange) -> Textbook:
    t = db.query(Textbook).filter(Textbook.id == r.textbook_id).first()
    if t is None:
        raise HTTPException(status_code=404, detail="교재를 찾을 수 없어요.")
    for v in (r.page_from, r.page_to):
        if v is not None and not 0 < v < 5000:
            raise HTTPException(status_code=422, detail="쪽 번호를 확인해 주세요.")
    if r.page_from and r.page_to and r.page_to < r.page_from:
        raise HTTPException(status_code=422, detail="끝 쪽은 시작 쪽과 같거나 뒤여야 해요.")
    return t


def default_title(t: Textbook, r: TextbookRange) -> str:
    """'수특 수1 42–51쪽' when the teacher leaves the name empty."""
    bits = [short_name(t), r.unit if not (r.page_from or r.page_to) else None, pages_text(r.page_from, r.page_to), r.problems]
    return " ".join(b for b in bits if b)


def attach_textbook(db: Session, assignment: Assignment, r: TextbookRange) -> None:
    check_range(db, r)
    db.add(
        AssignmentTextbook(
            assignment_id=assignment.id,
            textbook_id=r.textbook_id,
            unit=(r.unit or "").strip() or None,
            page_from=r.page_from,
            page_to=r.page_to,
            problems=(r.problems or "").strip()[:120] or None,
        )
    )
