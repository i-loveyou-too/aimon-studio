"""AIMON 2.0 — D-DAY preferences, FIX/PATCH numbering, lesson notes and the AI log.

New tables only (``math_v2_*``). The one change to an existing 2.0 table is three nullable
columns on ``math_v2_exams``, added by ``migrate_v2.ensure_columns`` at start-up.
"""

from ..orm import Column, Date, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, func
from ..orm import relationship

from .database import Base
from .models_v2 import Assignment, Exam


# Exam rows get these columns (see migrate_v2.V2_COLUMNS). Declared here so the ORM can use them.
Exam.kind = Column(String(20), nullable=True)  # naesin | suneung | mock | etc  (NULL = naesin)
Exam.end_date = Column(Date, nullable=True)  # last day of a multi-day exam
Exam.memo = Column(String(200), nullable=True)


class StudentPref(Base):
    """What the student wants on the home screen."""

    __tablename__ = "math_v2_student_prefs"

    id = Column(Integer, primary_key=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, unique=True, index=True)
    dday_mode = Column(String(20), nullable=False, default="both")  # both | naesin | suneung | hide
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class FixPatch(Base):
    """FIX (오답 교정) and PATCH (개념 보충) homework keep a running number per student."""

    __tablename__ = "math_v2_fixpatch"
    __table_args__ = (UniqueConstraint("student_id", "series", "no", name="uq_math_v2_fixpatch_no"),)

    id = Column(Integer, primary_key=True)
    assignment_id = Column(Integer, ForeignKey("math_v2_assignments.id"), nullable=False, unique=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    series = Column(String(10), nullable=False)  # FIX | PATCH
    no = Column(Integer, nullable=False)
    sources = Column(Text, nullable=True)  # JSON [{"kind": "mock", "attempt_id":, "exam_title":, "nos": []}, {"kind": "lesson", ...}]
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class LessonMock(Base):
    """A lesson can go over several mock exams, and one exam can come up in several lessons."""

    __tablename__ = "math_v2_lesson_mocks"
    __table_args__ = (UniqueConstraint("lesson_id", "attempt_id", name="uq_math_v2_lesson_mock"),)

    id = Column(Integer, primary_key=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=False, index=True)
    attempt_id = Column(Integer, ForeignKey("math_v2_mock_attempts.id"), nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class LessonNote(Base):
    """원문: whatever the teacher typed freely about the lesson. Teacher only."""

    __tablename__ = "math_v2_lesson_notes"

    id = Column(Integer, primary_key=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=False, unique=True, index=True)
    raw_memo = Column(Text, nullable=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class AiRun(Base):
    """Every Gemini request (and every cache hit), with tokens and an estimated cost."""

    __tablename__ = "math_v2_ai_runs"

    id = Column(Integer, primary_key=True)
    purpose = Column(String(30), nullable=False, default="lesson")  # lesson
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=True, index=True)
    input_hash = Column(String(64), nullable=False, index=True)
    prompt_version = Column(String(20), nullable=False)
    model = Column(String(60), nullable=False)
    status = Column(String(20), nullable=False)  # ok | cached | error
    cached_from_id = Column(Integer, nullable=True)
    input_json = Column(Text, nullable=True)
    output_json = Column(Text, nullable=True)  # validated suggestions
    warnings = Column(Text, nullable=True)  # JSON list
    applied = Column(Text, nullable=True)  # JSON {key: iso time}
    input_tokens = Column(Integer, nullable=False, default=0)
    output_tokens = Column(Integer, nullable=False, default=0)
    thinking_tokens = Column(Integer, nullable=False, default=0)
    cost_usd = Column(Float, nullable=False, default=0.0)
    latency_ms = Column(Integer, nullable=True)
    error = Column(String(300), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False, index=True)


Assignment.fixpatch = relationship(FixPatch, uselist=False, viewonly=True)
