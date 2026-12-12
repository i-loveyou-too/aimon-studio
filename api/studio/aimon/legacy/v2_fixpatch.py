"""AIMON 2.0 — FIX (오답 교정) / PATCH (개념 보충) homework (/v2/...).

A FIX or PATCH is a regular 2.0 assignment with a per-student running number and a record of
where it came from (a 모의고사 question, a lesson). Titles read "FIX 08 삼각방정식 오답 교정", the
same way they were written by hand before, and numbering continues from those old titles.
"""

import json
import re
from datetime import datetime
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from ..orm import func
from ..orm import Session

from .database import get_db
from .models_plus import FixPatch
from .models_v2 import Assignment, Lesson
from .textbook_common import TextbookRange, attach_textbook, check_range, default_title
from .v2 import AssignmentOut, assignment_out, get_assignment_or_404, get_student_or_404, kst_date, to_utc

router = APIRouter(prefix="/v2", tags=["v2-fixpatch"])

Series = Literal["FIX", "PATCH"]
TITLE_NO = re.compile(r"^\s*(FIX|PATCH)\s*0*(\d+)", re.IGNORECASE)


def next_numbers(db: Session, student_id: int) -> dict:
    out = {"FIX": 1, "PATCH": 1}
    for series, top in (
        db.query(FixPatch.series, func.max(FixPatch.no)).filter(FixPatch.student_id == student_id).group_by(FixPatch.series).all()
    ):
        out[series] = max(out[series], top + 1)
    # Homework named "FIX 07 ..." before this feature existed still counts.
    for (title,) in db.query(Assignment.title).filter(Assignment.student_id == student_id).all():
        m = TITLE_NO.match(title or "")
        if m:
            s = m.group(1).upper()
            out[s] = max(out[s], int(m.group(2)) + 1)
    return out


class Source(BaseModel):
    kind: Literal["mock", "lesson"]
    attempt_id: Optional[int] = None
    exam_title: Optional[str] = None
    nos: List[int] = []
    lesson_id: Optional[int] = None
    label: Optional[str] = None


def source_label(sources: List[dict]) -> Optional[str]:
    """'실전 모의고사 2회 21, 29번' / '11월 20일 수업'"""
    parts = []
    for s in sources:
        if s.get("kind") == "mock":
            nos = ", ".join(str(n) for n in s.get("nos") or [])
            parts.append(f"{s.get('exam_title') or '모의고사'}{' ' + nos + '번' if nos else ''}")
        elif s.get("kind") == "lesson" and s.get("label"):
            parts.append(s["label"])
    return ", ".join(parts) or None


def create_fixpatch(
    db: Session,
    *,
    client_request_id: Optional[str] = None,
    student_id: int,
    series: str,
    name: str,
    due_at: datetime,
    description: Optional[str] = None,
    lesson_id: Optional[int] = None,
    sources: Optional[List[dict]] = None,
    textbook: Optional[TextbookRange] = None,
) -> Assignment:
    if series not in ("FIX", "PATCH"):
        raise HTTPException(status_code=422, detail="FIX나 PATCH 중에 골라 주세요.")
    name = (name or "").strip()
    if not name and textbook is not None:
        name = default_title(check_range(db, textbook), textbook)
    if not name:
        raise HTTPException(status_code=422, detail="과제 이름을 적어 주세요.")
    sources = list(sources or [])
    if lesson_id:
        lesson = db.query(Lesson).filter(Lesson.id == lesson_id).first()
        if lesson is not None and not any(s.get("kind") == "lesson" for s in sources):
            d = kst_date(lesson.starts_at)
            sources.append({"kind": "lesson", "lesson_id": lesson.id, "label": f"{d.month}월 {d.day}일 수업"})
    no = next_numbers(db, student_id)[series]
    label = source_label(sources)
    desc = (description or "").strip()
    if label and "출처" not in desc:
        desc = f"출처: {label}. {desc}".strip()
    a = Assignment(
        client_request_id=client_request_id,
        student_id=student_id,
        lesson_id=lesson_id,
        title=f"{series} {no:02d} {name}"[:150],
        description=(desc[:297] + "...") if len(desc) > 300 else (desc or None),
        due_at=to_utc(due_at),
    )
    db.add(a)
    db.flush()
    db.add(
        FixPatch(
            assignment_id=a.id,
            student_id=student_id,
            series=series,
            no=no,
            sources=json.dumps(sources, ensure_ascii=False) if sources else None,
        )
    )
    if textbook is not None:
        attach_textbook(db, a, textbook)
    return a


class NextOut(BaseModel):
    FIX: int
    PATCH: int


@router.get("/admin/students/{student_id}/fixpatch-next", response_model=NextOut)
def admin_next(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    return NextOut(**next_numbers(db, student_id))


class FixPatchIn(BaseModel):
    client_request_id: Optional[str] = None
    student_id: int
    series: Series
    name: str = ""  # "삼각방정식 오답 교정" — the number is added for you; may be empty with a textbook
    due_at: datetime
    description: Optional[str] = None
    lesson_id: Optional[int] = None
    sources: List[Source] = []
    textbook: Optional[TextbookRange] = None


@router.post("/admin/fixpatch", response_model=AssignmentOut, status_code=201)
def admin_create_fixpatch(payload: FixPatchIn, db: Session = Depends(get_db)):
    if payload.client_request_id:
        existing = db.query(Assignment).filter(Assignment.client_request_id == payload.client_request_id).first()
        if existing is not None:
            if existing.student_id != payload.student_id:
                raise HTTPException(status_code=409, detail="요청 식별자가 다른 학생 과제에 사용됐어요.")
            return assignment_out(existing)
    get_student_or_404(db, payload.student_id)
    a = create_fixpatch(
        db,
        student_id=payload.student_id,
        client_request_id=payload.client_request_id,
        series=payload.series,
        name=payload.name,
        due_at=payload.due_at,
        description=payload.description,
        lesson_id=payload.lesson_id,
        sources=[s.model_dump(exclude_none=True) for s in payload.sources],
        textbook=payload.textbook,
    )
    db.commit()
    return assignment_out(get_assignment_or_404(db, a.id))
