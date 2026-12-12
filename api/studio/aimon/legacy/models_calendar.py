"""AIMON 2.0 — 수업 캘린더 연결 테이블.

The schedule itself stays in the 1.0 tables (``student_lesson_schedules`` for 고정 수업 rules and
``student_lesson_events`` for 변동 수업, 보강, 취소, 변경), so 1.0 screens keep showing the same
calendar. These new tables only add what 2.0 needs on top:

- which 2.0 수업 기록 (``math_v2_lessons``: 리포트, 과제) belongs to which calendar event,
- a change history for 취소·휴강·변경·보강,
- PDF 자료 attached to a homework.
"""

from ..orm import Column, DateTime, ForeignKey, Integer, LargeBinary, String, Text, func
from ..orm import deferred, relationship

from .database import Base
from .models_v2 import Assignment


class LessonEventLink(Base):
    __tablename__ = "math_v2_lesson_event_links"

    id = Column(Integer, primary_key=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=False, unique=True, index=True)
    event_id = Column(Integer, ForeignKey("student_lesson_events.id"), nullable=False, unique=True, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class LessonChange(Base):
    """One line per calendar action, never deleted: 등록, 변경, 휴강, 취소, 보강, 되돌림, 반복 변경."""

    __tablename__ = "math_v2_lesson_changes"

    id = Column(Integer, primary_key=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    schedule_id = Column(Integer, nullable=True, index=True)
    event_id = Column(Integer, nullable=True, index=True)
    action = Column(String(20), nullable=False)  # create | move | cancel | holiday | makeup | restore | split | end
    scope = Column(String(10), nullable=False, default="one")  # one | following
    before = Column(Text, nullable=True)  # JSON
    after = Column(Text, nullable=True)  # JSON
    reason = Column(String(300), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)


class AssignmentMaterial(Base):
    """PDF·사진 the teacher hands out with a homework (학생은 받기만 해요)."""

    __tablename__ = "math_v2_assignment_materials"

    id = Column(Integer, primary_key=True)
    assignment_id = Column(Integer, ForeignKey("math_v2_assignments.id"), nullable=False, index=True)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    data = deferred(Column(LargeBinary, nullable=False))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


Assignment.materials = relationship(AssignmentMaterial, viewonly=True, order_by=AssignmentMaterial.id)

_ready = {"ok": False, "checked": float("-inf")}


def materials_of(assignment) -> list:
    """Homework PDFs, or [] while migration 040 has not created the table yet (never breaks a list)."""
    import time

    from ..orm import inspect

    if not _ready["ok"] and time.monotonic() - _ready["checked"] > 60:
        _ready["checked"] = time.monotonic()
        try:
            session = inspect(assignment).session
            bind = session.get_bind() if session is not None else None
            _ready["ok"] = bool(bind is not None and inspect(bind).has_table(AssignmentMaterial.__tablename__))
        except Exception:
            _ready["ok"] = False
    return list(assignment.materials) if _ready["ok"] else []
