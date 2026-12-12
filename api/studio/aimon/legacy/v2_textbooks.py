"""AIMON 2.0 — 교재 (/v2/...): catalogue, each student's 주교재/부교재, and homework from a textbook."""

import json
from datetime import date, datetime
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from ..orm import Session, selectinload

from .database import get_db
from .models_textbook import AssignmentTextbook, StudentTextbook, Textbook
from .models_v2 import Assignment
from .textbook_common import Unit, parse_units
from .v2 import aware, get_student_or_404

router = APIRouter(prefix="/v2", tags=["v2-textbooks"])

KINDS = ["개념서", "유형서", "기출", "EBS", "학교", "기타"]


# ---------------------------------------------------------------- helpers


# ---------------------------------------------------------------- catalogue


class TextbookOut(BaseModel):
    id: int
    title: str
    short_title: Optional[str]
    publisher: Optional[str]
    subject: Optional[str]
    kind: Optional[str]
    units: List[Unit]
    memo: Optional[str]
    students: int  # how many students use it now


def textbook_out(t: Textbook, students: int = 0) -> TextbookOut:
    return TextbookOut(
        id=t.id,
        title=t.title,
        short_title=t.short_title,
        publisher=t.publisher,
        subject=t.subject,
        kind=t.kind,
        units=parse_units(t.units),
        memo=t.memo,
        students=students,
    )


def usage_counts(db: Session) -> dict:
    out: dict = {}
    for st in db.query(StudentTextbook).filter(StudentTextbook.is_active.is_(True)).all():
        out[st.textbook_id] = out.get(st.textbook_id, 0) + 1
    return out


@router.get("/admin/textbooks", response_model=List[TextbookOut])
def admin_textbooks(q: Optional[str] = None, db: Session = Depends(get_db)):
    query = db.query(Textbook)
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(Textbook.title.ilike(like) | Textbook.short_title.ilike(like) | Textbook.publisher.ilike(like))
    counts = usage_counts(db)
    return [textbook_out(t, counts.get(t.id, 0)) for t in query.order_by(Textbook.subject, Textbook.title).all()]


class TextbookIn(BaseModel):
    title: str
    short_title: Optional[str] = None
    publisher: Optional[str] = None
    subject: Optional[str] = None
    kind: Optional[str] = None
    units: List[Unit] = []
    memo: Optional[str] = None


def apply_textbook(t: Textbook, p: TextbookIn) -> None:
    if not p.title.strip():
        raise HTTPException(status_code=422, detail="교재 이름을 적어 주세요.")
    for u in p.units:
        if not u.name.strip():
            raise HTTPException(status_code=422, detail="단원 이름이 빈 줄이 있어요.")
        if u.page_from and u.page_to and u.page_to < u.page_from:
            raise HTTPException(status_code=422, detail=f"{u.name}: 끝 쪽이 시작 쪽보다 앞이에요.")
    t.title = p.title.strip()
    t.short_title = (p.short_title or "").strip() or None
    t.publisher = (p.publisher or "").strip() or None
    t.subject = (p.subject or "").strip() or None
    t.kind = (p.kind or "").strip() or None
    t.units = json.dumps([u.model_dump() for u in p.units], ensure_ascii=False) if p.units else None
    t.memo = (p.memo or "").strip() or None


@router.post("/admin/textbooks", response_model=TextbookOut, status_code=201)
def admin_create_textbook(payload: TextbookIn, db: Session = Depends(get_db)):
    t = Textbook()
    apply_textbook(t, payload)
    db.add(t)
    db.commit()
    return textbook_out(t)


@router.put("/admin/textbooks/{textbook_id}", response_model=TextbookOut)
def admin_update_textbook(textbook_id: int, payload: TextbookIn, db: Session = Depends(get_db)):
    t = db.query(Textbook).filter(Textbook.id == textbook_id).first()
    if t is None:
        raise HTTPException(status_code=404, detail="교재를 찾을 수 없어요.")
    apply_textbook(t, payload)
    db.commit()
    return textbook_out(t, usage_counts(db).get(t.id, 0))


@router.delete("/admin/textbooks/{textbook_id}", status_code=204)
def admin_delete_textbook(textbook_id: int, db: Session = Depends(get_db)):
    t = db.query(Textbook).filter(Textbook.id == textbook_id).first()
    if t is None:
        raise HTTPException(status_code=404, detail="교재를 찾을 수 없어요.")
    if db.query(AssignmentTextbook).filter(AssignmentTextbook.textbook_id == textbook_id).count():
        raise HTTPException(status_code=409, detail="이 교재로 낸 과제가 있어서 지울 수 없어요. 학생 교재에서 '다 끝냄'으로 바꿔 주세요.")
    db.query(StudentTextbook).filter(StudentTextbook.textbook_id == textbook_id).delete()
    db.delete(t)
    db.commit()
    return Response(status_code=204)


# ---------------------------------------------------------------- per student


class LastRange(BaseModel):
    assignment_id: int
    title: str
    unit: Optional[str]
    page_from: Optional[int]
    page_to: Optional[int]
    problems: Optional[str]
    due_at: datetime


class StudentTextbookOut(BaseModel):
    link_id: int
    role: Literal["main", "sub"]
    position: int
    is_active: bool
    started_on: Optional[date]
    textbook: TextbookOut
    homework_count: int
    last: Optional[LastRange]
    next_page: Optional[int]  # one past the furthest page assigned so far


def student_textbooks(db: Session, student_id: int, active_only: bool) -> List[StudentTextbookOut]:
    q = db.query(StudentTextbook).options(selectinload(StudentTextbook.textbook)).filter(StudentTextbook.student_id == student_id)
    if active_only:
        q = q.filter(StudentTextbook.is_active.is_(True))
    links = q.all()
    refs = (
        db.query(AssignmentTextbook, Assignment)
        .join(Assignment, Assignment.id == AssignmentTextbook.assignment_id)
        .filter(Assignment.student_id == student_id)
        .all()
    )
    by_book: dict = {}
    for ref, a in refs:
        by_book.setdefault(ref.textbook_id, []).append((ref, a))
    out = []
    for link in links:
        items = by_book.get(link.textbook_id, [])
        last = max(items, key=lambda x: (aware(x[1].due_at), x[1].id), default=None)
        furthest = max((r.page_to or r.page_from or 0 for r, _ in items), default=0)
        out.append(
            StudentTextbookOut(
                link_id=link.id,
                role=link.role if link.role in ("main", "sub") else "main",
                position=link.position,
                is_active=link.is_active,
                started_on=link.started_on,
                textbook=textbook_out(link.textbook),
                homework_count=len(items),
                last=LastRange(
                    assignment_id=last[1].id,
                    title=last[1].title,
                    unit=last[0].unit,
                    page_from=last[0].page_from,
                    page_to=last[0].page_to,
                    problems=last[0].problems,
                    due_at=aware(last[1].due_at),
                )
                if last
                else None,
                next_page=furthest + 1 if furthest else None,
            )
        )
    # 주교재 first, then the teacher's order, finished books last
    out.sort(key=lambda s: (not s.is_active, s.role != "main", s.position, s.textbook.title))
    return out


@router.get("/admin/students/{student_id}/textbooks", response_model=List[StudentTextbookOut])
def admin_student_textbooks(student_id: int, include_done: bool = True, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    return student_textbooks(db, student_id, active_only=not include_done)


@router.get("/students/{student_id}/textbooks", response_model=List[StudentTextbookOut])
def student_my_textbooks(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    return student_textbooks(db, student_id, active_only=True)


class LinkIn(BaseModel):
    textbook_id: int
    role: Literal["main", "sub"] = "main"
    started_on: Optional[date] = None


@router.post("/admin/students/{student_id}/textbooks", response_model=List[StudentTextbookOut], status_code=201)
def admin_add_student_textbook(student_id: int, payload: LinkIn, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    if db.query(Textbook).filter(Textbook.id == payload.textbook_id).first() is None:
        raise HTTPException(status_code=404, detail="교재를 찾을 수 없어요.")
    link = (
        db.query(StudentTextbook)
        .filter(StudentTextbook.student_id == student_id, StudentTextbook.textbook_id == payload.textbook_id)
        .first()
    )
    if link is not None:
        # Adding a finished book again brings it back.
        link.is_active = True
        link.role = payload.role
    else:
        top = db.query(StudentTextbook).filter(StudentTextbook.student_id == student_id).count()
        db.add(StudentTextbook(student_id=student_id, textbook_id=payload.textbook_id, role=payload.role, position=top, started_on=payload.started_on))
    db.commit()
    return student_textbooks(db, student_id, active_only=False)


class LinkPatch(BaseModel):
    role: Optional[Literal["main", "sub"]] = None
    is_active: Optional[bool] = None
    position: Optional[int] = None


@router.patch("/admin/student-textbooks/{link_id}", response_model=List[StudentTextbookOut])
def admin_update_student_textbook(link_id: int, payload: LinkPatch, db: Session = Depends(get_db)):
    link = db.query(StudentTextbook).filter(StudentTextbook.id == link_id).first()
    if link is None:
        raise HTTPException(status_code=404, detail="학생 교재를 찾을 수 없어요.")
    for k, v in payload.model_dump(exclude_unset=True).items():
        if v is not None:
            setattr(link, k, v)
    db.commit()
    return student_textbooks(db, link.student_id, active_only=False)


@router.delete("/admin/student-textbooks/{link_id}", response_model=List[StudentTextbookOut])
def admin_remove_student_textbook(link_id: int, db: Session = Depends(get_db)):
    """Takes the book off the student's list. Homework already given keeps its textbook range."""
    link = db.query(StudentTextbook).filter(StudentTextbook.id == link_id).first()
    if link is None:
        raise HTTPException(status_code=404, detail="학생 교재를 찾을 수 없어요.")
    sid = link.student_id
    db.delete(link)
    db.commit()
    return student_textbooks(db, sid, active_only=False)
