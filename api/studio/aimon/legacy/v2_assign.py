"""AIMON 2.0 — 과제 관리: 수정, 복제, 숨기기, 취소, 삭제, 여러 개 한꺼번에.

Nothing a student handed in is ever lost: 삭제 only sets ``deleted_at`` and every query in the
app stops seeing the row (one ORM rule, below), 취소 and 숨기기 keep the row visible to the
teacher and take it off the student's and parent's screens. All three can be undone.

Who sees what is decided once per request from the URL (``AudienceMiddleware``):
- student / parent screens (and the 리포트 a parent reads): no 삭제, 숨김 or 취소 homework
- the teacher's calendar and student summary: no 삭제 or 취소 homework
- every other teacher screen: no 삭제 homework (숨김·취소 show with a label)
"""

from __future__ import annotations

import contextvars
from datetime import datetime
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from ..orm import Select, event
from ..orm import Session, with_loader_criteria

from .database import get_db
from .models_calendar import AssignmentMaterial
from .models_mock import MockAttempt, MockFile, MockTask
from .models_plus import FixPatch
from .models_textbook import AssignmentTextbook
from .models_v2 import Assignment
from .textbook_common import TextbookRange, attach_textbook, check_range
from .v2 import AssignmentOut, assignment_out, get_assignment_or_404, get_student_or_404, now_utc, to_utc

router = APIRouter(prefix="/v2", tags=["v2-assignments"])

# ---------------------------------------------------------------- visibility

AUDIENCE: contextvars.ContextVar[str] = contextvars.ContextVar("v2_assignment_audience", default="teacher")

STUDENT_PREFIXES = ("/v2/students/", "/v2/parent/", "/v2/lessons", "/v2/assignments", "/v2/submissions", "/v2/me", "/v2/admin/reports")
SUMMARY_PREFIXES = ("/v2/admin/calendar",)


def audience_for(path: str) -> str:
    if path.startswith(STUDENT_PREFIXES):
        return "student"
    if path.startswith(SUMMARY_PREFIXES) or (path.startswith("/v2/admin/students/") and path.endswith("/overview")):
        return "summary"
    return "teacher"


class AudienceMiddleware:
    """Pure ASGI so the context variable reaches the endpoint (sync endpoints copy the context)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            return await self.app(scope, receive, send)
        token = AUDIENCE.set(audience_for(scope.get("path", "")))
        try:
            await self.app(scope, receive, send)
        finally:
            AUDIENCE.reset(token)


@event.listens_for(Session, "do_orm_execute")
def _hide_removed_assignments(state):
    if not state.is_select or state.execution_options.get("include_removed_assignments"):
        return
    if not isinstance(state.statement, Select):  # text() and the like: leave alone
        return
    who = AUDIENCE.get()
    if who == "student":
        crit = lambda cls: cls.deleted_at.is_(None) & cls.hidden_at.is_(None) & cls.cancelled_at.is_(None)  # noqa: E731
    elif who == "summary":
        crit = lambda cls: cls.deleted_at.is_(None) & cls.cancelled_at.is_(None)  # noqa: E731
    else:
        crit = lambda cls: cls.deleted_at.is_(None)  # noqa: E731
    state.statement = state.statement.options(with_loader_criteria(Assignment, crit, include_aliases=True))


def with_removed(db: Session, assignment_id: int) -> Assignment:
    """Find an assignment even if it was deleted (for 되돌리기)."""
    a = (
        db.query(Assignment)
        .execution_options(include_removed_assignments=True)
        .filter(Assignment.id == assignment_id)
        .first()
    )
    if a is None:
        raise HTTPException(status_code=404, detail="과제를 찾을 수 없어요.")
    return a


def has_records(db: Session, a: Assignment) -> bool:
    """제출·채점 기록이 있는지 (있으면 무엇을 해도 기록은 남겨요)."""
    if a.submitted_at or a.reviewed_at or a.status != "assigned" or a.submissions:
        return True
    attempt = db.query(MockAttempt).filter(MockAttempt.assignment_id == a.id).first()
    return bool(attempt and (attempt.answers or attempt.reported_score is not None or attempt.result_submitted_at or attempt.status != "draft"))


# ---------------------------------------------------------------- edit


class RangePatch(BaseModel):
    textbook_id: Optional[int] = None  # None with clear=True removes the 교재 범위
    unit: Optional[str] = None
    page_from: Optional[int] = None
    page_to: Optional[int] = None
    problems: Optional[str] = None
    clear: bool = False


class AssignmentPatch(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    due_at: Optional[datetime] = None
    lesson_id: Optional[int] = None
    clear_lesson: bool = False
    textbook: Optional[RangePatch] = None
    priority: Optional[Literal["high", "normal", "low"]] = None


@router.patch("/admin/assignments/{assignment_id}", response_model=AssignmentOut)
def admin_edit_assignment(assignment_id: int, payload: AssignmentPatch, db: Session = Depends(get_db)):
    """과제명·설명·마감·수업·교재 범위 수정. 제출물과 채점은 그대로예요."""
    a = get_assignment_or_404(db, assignment_id)
    if payload.title is not None:
        title = payload.title.strip()
        if not title:
            raise HTTPException(status_code=422, detail="과제 이름을 비울 수 없어요.")
        fp = db.query(FixPatch).filter(FixPatch.assignment_id == a.id).first()
        if fp is not None and not title.upper().startswith(f"{fp.series} "):
            title = f"{fp.series} {fp.no:02d} {title}"  # FIX/PATCH 번호는 지켜요
        a.title = title[:150]
    if payload.description is not None:
        d = payload.description.strip()
        if len(d) > 300:
            raise HTTPException(status_code=422, detail="설명은 300자까지예요.")
        a.description = d or None
    if payload.due_at is not None:
        due = to_utc(payload.due_at)
        a.due_at = due
        task = db.query(MockTask).filter(MockTask.assignment_id == a.id).first()
        if task is not None:
            task.result_due_at = due if task.note_due_at is None or due <= task.note_due_at else task.result_due_at
    if payload.priority is not None:
        a.priority = None if payload.priority == "normal" else payload.priority
    if payload.clear_lesson:
        a.lesson_id = None
    elif payload.lesson_id is not None:
        a.lesson_id = payload.lesson_id
    if payload.textbook is not None:
        ref = db.query(AssignmentTextbook).filter(AssignmentTextbook.assignment_id == a.id).first()
        if payload.textbook.clear:
            if ref is not None:
                db.delete(ref)
        else:
            r = payload.textbook
            tid = r.textbook_id or (ref.textbook_id if ref else None)
            if tid is None:
                raise HTTPException(status_code=422, detail="교재를 골라 주세요.")
            rng = TextbookRange(textbook_id=tid, unit=r.unit, page_from=r.page_from, page_to=r.page_to, problems=r.problems)
            check_range(db, rng)
            if ref is not None:
                db.delete(ref)
                db.flush()
            attach_textbook(db, a, rng)
    db.commit()
    db.expire_all()
    return assignment_out(get_assignment_or_404(db, assignment_id))


# ---------------------------------------------------------------- copy


class CopyIn(BaseModel):
    student_ids: List[int] = []  # 비우면 같은 학생
    due_at: Optional[datetime] = None
    with_materials: bool = True


@router.post("/admin/assignments/{assignment_id}/duplicate", response_model=List[AssignmentOut], status_code=201)
def admin_duplicate_assignment(assignment_id: int, payload: CopyIn, db: Session = Depends(get_db)):
    """복제: 이름·설명·교재 범위·자료를 그대로 새 과제로. FIX/PATCH는 다음 번호, 모의고사는 다른 학생에게만."""
    from .v2_fixpatch import create_fixpatch

    src = get_assignment_or_404(db, assignment_id)
    targets = payload.student_ids or [src.student_id]
    due = to_utc(payload.due_at) if payload.due_at else src.due_at
    ref = src.textbook_ref
    rng = TextbookRange(textbook_id=ref.textbook_id, unit=ref.unit, page_from=ref.page_from, page_to=ref.page_to, problems=ref.problems) if ref else None
    fp = db.query(FixPatch).filter(FixPatch.assignment_id == src.id).first()
    task = db.query(MockTask).filter(MockTask.assignment_id == src.id).first()
    made: List[int] = []
    for sid in targets:
        get_student_or_404(db, sid)
        if task is not None:
            if task.exam_id is not None and db.query(MockAttempt).filter(MockAttempt.exam_id == task.exam_id, MockAttempt.student_id == sid).first():
                raise HTTPException(status_code=409, detail="이미 이 모의고사를 받은 학생이 있어요. 모의고사는 학생마다 한 번만 낼 수 있어요.")
            a = Assignment(student_id=sid, lesson_id=src.lesson_id if sid == src.student_id else None, title=src.title, description=src.description, due_at=due)
            db.add(a)
            db.flush()
            db.add(MockTask(assignment_id=a.id, exam_id=task.exam_id, result_modes=task.result_modes, note_mode=task.note_mode, note_scope=task.note_scope,
                            note_items=task.note_items, result_due_at=due, note_due_at=task.note_due_at if task.note_due_at and task.note_due_at >= due else None))
            if task.exam_id is not None:
                db.add(MockAttempt(exam_id=task.exam_id, student_id=sid, assignment_id=a.id))
        elif fp is not None:
            name = src.title
            prefix = f"{fp.series} {fp.no:02d} "
            if name.startswith(prefix):
                name = name[len(prefix):]
            a = create_fixpatch(db, student_id=sid, series=fp.series, name=name, due_at=due, description=src.description,
                                lesson_id=src.lesson_id if sid == src.student_id else None, textbook=rng)
        else:
            a = Assignment(student_id=sid, lesson_id=src.lesson_id if sid == src.student_id else None, title=src.title, description=src.description, due_at=due,
                           priority=src.priority)
            db.add(a)
            db.flush()
            if rng is not None:
                attach_textbook(db, a, rng)
        db.flush()
        if payload.with_materials:
            for m in db.query(AssignmentMaterial).filter(AssignmentMaterial.assignment_id == src.id).all():
                db.add(AssignmentMaterial(assignment_id=a.id, file_name=m.file_name, content_type=m.content_type, size=m.size, data=m.data))
        made.append(a.id)
    db.commit()
    db.expire_all()
    return [assignment_out(get_assignment_or_404(db, i)) for i in made]


# ---------------------------------------------------------------- hide / cancel / delete (one or many)

Action = Literal["hide", "unhide", "cancel", "restore", "delete", "undelete", "due"]


@router.post("/admin/assignments/{assignment_id}/teacher-completion", response_model=AssignmentOut)
def admin_teacher_complete_assignment(assignment_id: int, db: Session = Depends(get_db)):
    """선생님이 학생 제출 없이 과제를 완료 처리해요. 학생 제출 기록은 만들지 않아요."""
    a = get_assignment_or_404(db, assignment_id)
    if a.status == "done":
        raise HTTPException(status_code=409, detail="이미 완료된 과제예요.")
    mock_attempt = None
    if a.mock_task is not None:
        mock_attempt = db.query(MockAttempt).filter(MockAttempt.assignment_id == a.id).first()
        if mock_attempt is not None and (
            mock_attempt.result_submitted_at is not None
            or mock_attempt.note_submitted_at is not None
            or mock_attempt.status in ("submitted", "confirmed", "resubmit")
        ):
            raise HTTPException(status_code=409, detail="학생이 제출한 모의고사는 성적 확인 화면에서 처리해 주세요.")
        if mock_attempt is not None and db.query(MockFile.id).filter(MockFile.attempt_id == mock_attempt.id).first() is not None:
            raise HTTPException(status_code=409, detail="학생이 제출한 모의고사는 성적 확인 화면에서 처리해 주세요.")
    if a.status == "submitted" or a.submitted_at is not None or a.submissions:
        raise HTTPException(status_code=409, detail="학생이 제출한 과제는 제출·검수 흐름에서 처리해 주세요.")
    a.status = "done"
    a.reviewed_at = now_utc()
    a.teacher_completed_at = a.reviewed_at
    db.commit()
    return assignment_out(get_assignment_or_404(db, a.id))


@router.delete("/admin/assignments/{assignment_id}/teacher-completion", response_model=AssignmentOut)
def admin_undo_teacher_completion(assignment_id: int, db: Session = Depends(get_db)):
    """교사 완료를 되돌려 과제를 다시 미제출 상태로 돌려요."""
    a = get_assignment_or_404(db, assignment_id)
    if a.teacher_completed_at is None:
        raise HTTPException(status_code=409, detail="선생님이 완료 처리한 과제가 아니에요.")
    a.status = "assigned"
    a.reviewed_at = None
    a.teacher_completed_at = None
    db.commit()
    return assignment_out(get_assignment_or_404(db, a.id))


class BulkIn(BaseModel):
    ids: List[int]
    action: Action
    due_at: Optional[datetime] = None  # action == due
    reason: Optional[str] = None  # action == cancel


class BulkOut(BaseModel):
    changed: List[AssignmentOut]
    kept_records: int  # how many had 제출·채점 기록 (kept as they were)
    message: str


LABEL = {"hide": "숨겼어요", "unhide": "다시 보이게 했어요", "cancel": "취소했어요", "restore": "취소를 되돌렸어요", "delete": "삭제했어요",
         "undelete": "삭제를 되돌렸어요", "due": "마감을 바꿨어요"}


def apply_action(db: Session, a: Assignment, payload: BulkIn, now: datetime) -> None:
    act = payload.action
    if act == "hide":
        a.hidden_at = a.hidden_at or now
    elif act == "unhide":
        a.hidden_at = None
    elif act == "cancel":
        a.cancelled_at = a.cancelled_at or now
        a.cancel_reason = (payload.reason or "").strip()[:200] or a.cancel_reason
    elif act == "restore":
        a.cancelled_at = None
        a.cancel_reason = None
    elif act == "delete":
        a.deleted_at = a.deleted_at or now
    elif act == "undelete":
        a.deleted_at = None
    elif act == "due":
        if payload.due_at is None:
            raise HTTPException(status_code=422, detail="새 마감을 골라 주세요.")
        a.due_at = to_utc(payload.due_at)
        task = db.query(MockTask).filter(MockTask.assignment_id == a.id).first()
        if task is not None:
            task.result_due_at = a.due_at


@router.post("/admin/assignments/bulk", response_model=BulkOut)
def admin_bulk_assignments(payload: BulkIn, db: Session = Depends(get_db)):
    """한 개든 여러 개든 같은 길. 하나라도 못 찾으면 아무것도 바꾸지 않아요."""
    ids = sorted(set(payload.ids))
    if not ids:
        raise HTTPException(status_code=422, detail="과제를 골라 주세요.")
    if len(ids) > 200:
        raise HTTPException(status_code=422, detail="한 번에 200개까지 바꿀 수 있어요.")
    rows = db.query(Assignment).execution_options(include_removed_assignments=payload.action == "undelete").filter(Assignment.id.in_(ids)).all()
    if len(rows) != len(ids):
        raise HTTPException(status_code=404, detail="찾을 수 없는 과제가 있어요. 새로고침해 주세요.")
    now = now_utc()
    kept = 0
    for a in rows:
        if payload.action in ("delete", "cancel") and has_records(db, a):
            kept += 1
        apply_action(db, a, payload, now)
    db.commit()
    db.expire_all()
    if payload.action == "delete":
        changed: List[AssignmentOut] = []
    else:
        changed = [assignment_out(get_assignment_or_404(db, i)) for i in ids]
    msg = f"{len(ids)}개 과제를 {LABEL[payload.action]}."
    if kept:
        msg += f" 제출·채점 기록이 있는 {kept}개는 기록을 그대로 남겼어요."
    return BulkOut(changed=changed, kept_records=kept, message=msg)


class ImpactOut(BaseModel):
    id: int
    title: str
    has_records: bool
    submissions: int
    status: str


@router.get("/admin/assignments/{assignment_id}/impact", response_model=ImpactOut)
def admin_assignment_impact(assignment_id: int, db: Session = Depends(get_db)):
    """삭제·취소 확인 창에 보여 줄 내용."""
    a = get_assignment_or_404(db, assignment_id)
    return ImpactOut(id=a.id, title=a.title, has_records=has_records(db, a), submissions=len(a.submissions), status=a.status)
