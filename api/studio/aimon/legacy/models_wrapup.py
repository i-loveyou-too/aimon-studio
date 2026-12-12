"""AIMON 2.1 — 수업 마무리 draft: one per lesson, autosaved until it is sent.

The 원문 itself lives in LessonNote.raw_memo (shared with the 수업 기록 editor); the files and the
homework rows live in an AssignmentImport (import_id). This row keeps the 리포트 draft in between,
so nothing typed or attached is lost when the screen closes or AI fails.
"""

from ..orm import Column, DateTime, ForeignKey, Integer, String, Text, func

from .database import Base


class LessonWrapup(Base):
    __tablename__ = "math_v2_lesson_wrapups"

    id = Column(Integer, primary_key=True, index=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id"), nullable=False, unique=True, index=True)
    report_json = Column(Text, nullable=True)  # topics, good, fix, next_prep, understanding, wrong_items, private_memo
    notes = Column(Text, nullable=True)  # JSON list shown above the review
    import_id = Column(Integer, ForeignKey("math_v2_assignment_imports.id"), nullable=True)
    status = Column(String(20), nullable=False, default="draft")  # draft | analyzed | saved | published
    published_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
