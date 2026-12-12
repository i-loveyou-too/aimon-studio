"""AIMON 2.0 data model.

All tables use the ``math_v2_`` prefix so the existing 1.0 tables stay untouched.
Students and admins are shared with 1.0 (``math_students`` / ``math_admins``).
"""

from ..orm import (
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    Time,
    func,
)
from ..orm import deferred, relationship

from .database import Base


class ScheduleItem(Base):
    """A block on the student's weekly timetable (school, academy, self-study...).

    Either ``weekday`` (0=Mon ... 6=Sun, repeats every week) or ``date`` (one-off) is set.
    """

    __tablename__ = "math_v2_schedule_items"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    kind = Column(String(20), nullable=False, default="self")  # school | academy | self | etc
    title = Column(String(100), nullable=False)
    note = Column(String(200), nullable=True)
    weekday = Column(Integer, nullable=True)
    date = Column(Date, nullable=True)
    start_time = Column(Time, nullable=False)
    end_time = Column(Time, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Lesson(Base):
    __tablename__ = "math_v2_lessons"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    starts_at = Column(DateTime(timezone=True), nullable=False, index=True)
    ends_at = Column(DateTime(timezone=True), nullable=False)
    subject = Column(String(50), nullable=False)  # 수학Ⅰ, 수학Ⅱ ...
    title = Column(String(120), nullable=False)  # 삼각함수의 그래프
    session_no = Column(Integer, nullable=True)
    topics = Column(String(300), nullable=True)  # 배운 내용
    materials = Column(String(300), nullable=True)  # 자료
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    feedback = relationship("LessonFeedback", back_populates="lesson", uselist=False, cascade="all, delete-orphan")
    assignments = relationship("Assignment", back_populates="lesson")


class LessonFeedback(Base):
    __tablename__ = "math_v2_lesson_feedback"

    id = Column(Integer, primary_key=True, index=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=False, unique=True)
    understanding = Column(Integer, nullable=True)  # 1..5
    good = Column(Text, nullable=True)
    fix = Column(Text, nullable=True)
    wrong_items = Column(String(200), nullable=True)  # "4,9,13"
    wrong_note = Column(String(200), nullable=True)  # "FIX 07에 들어 있어요"
    next_prep = Column(Text, nullable=True)
    private_memo = Column(Text, nullable=True)  # never sent to students/parents
    is_published = Column(Boolean, nullable=False, default=True)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    lesson = relationship("Lesson", back_populates="feedback")


class Assignment(Base):
    """Homework. ``status`` is the stored state; 'late' is derived from due_at at read time."""

    __tablename__ = "math_v2_assignments"

    id = Column(Integer, primary_key=True, index=True)
    client_request_id = Column(String(64), nullable=True, unique=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=True, index=True)
    title = Column(String(150), nullable=False)
    description = Column(String(300), nullable=True)
    due_at = Column(DateTime(timezone=True), nullable=False, index=True)
    original_due_at = Column(DateTime(timezone=True), nullable=True)  # set when reassigned
    status = Column(String(20), nullable=False, default="assigned")  # assigned | submitted | resubmit | done
    teacher_memo = Column(Text, nullable=True)
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    reviewed_at = Column(DateTime(timezone=True), nullable=True)
    teacher_completed_at = Column(DateTime(timezone=True), nullable=True)  # teacher marked complete without student submission
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    # 과제 관리 (migration 041). Nothing is ever hard-deleted once handed out:
    hidden_at = Column(DateTime(timezone=True), nullable=True)  # 숨김: the student and parent don't see it
    cancelled_at = Column(DateTime(timezone=True), nullable=True)  # 취소: kept for the record, off every to-do list
    cancel_reason = Column(String(200), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)  # 삭제: gone from every screen, rows kept
    priority = Column(String(10), nullable=True)  # high | low (보통은 비움)

    lesson = relationship("Lesson", back_populates="assignments")
    submissions = relationship(
        "Submission",
        back_populates="assignment",
        cascade="all, delete-orphan",
        order_by="Submission.id",
    )


class Submission(Base):
    """One uploaded file (PDF or photo). Bytes live in the DB so Render's ephemeral disk is not a problem."""

    __tablename__ = "math_v2_submissions"

    id = Column(Integer, primary_key=True, index=True)
    assignment_id = Column(Integer, ForeignKey("math_v2_assignments.id"), nullable=False, index=True)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    data = deferred(Column(LargeBinary, nullable=False))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    submitted_by = Column(String(20), nullable=False, server_default="student")

    assignment = relationship("Assignment", back_populates="submissions")


class Exam(Base):
    """시험 D-day."""

    __tablename__ = "math_v2_exams"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    title = Column(String(100), nullable=False)
    date = Column(Date, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Report(Base):
    """A period summary the teacher publishes for the student and parents.

    Numbers and lesson notes are computed from the period at read time, so a report
    always matches the latest records; only the teacher's comment is stored.
    """

    __tablename__ = "math_v2_reports"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    title = Column(String(100), nullable=False)
    period_start = Column(Date, nullable=False)
    period_end = Column(Date, nullable=False)  # inclusive
    teacher_comment = Column(Text, nullable=True)
    is_published = Column(Boolean, nullable=False, default=False)
    published_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class ParentLink(Base):
    """Private link a parent opens without logging in. Re-issuing deactivates the old one."""

    __tablename__ = "math_v2_parent_links"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    token = Column(String(64), nullable=False, unique=True, index=True)
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
