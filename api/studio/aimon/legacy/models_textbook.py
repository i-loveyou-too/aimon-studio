"""AIMON 2.0 — textbooks (교재), each student's 주교재/부교재, and homework ranges in a textbook.

New tables only. Modelled on 1.0's textbook catalogue + per-student textbooks, kept simple:
a textbook has an optional table of contents (단원 with page ranges), and a homework can point
at a textbook range so the next homework can pick up where the last one stopped.
"""

from ..orm import Boolean, Column, Date, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, func
from ..orm import relationship

from .database import Base
from .models_v2 import Assignment


class Textbook(Base):
    __tablename__ = "math_v2_textbooks"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String(120), nullable=False, index=True)  # 수능특강 수학Ⅰ
    short_title = Column(String(40), nullable=True)  # 수특 수1 — used in homework titles
    publisher = Column(String(60), nullable=True)  # EBS
    subject = Column(String(40), nullable=True)  # 수학Ⅰ
    kind = Column(String(20), nullable=True)  # 개념서 | 유형서 | 기출 | EBS | 학교 | 기타
    units = Column(Text, nullable=True)  # JSON [{"name": "지수", "from": 8, "to": 25}]
    memo = Column(String(300), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class StudentTextbook(Base):
    """A student can have several 주교재 at once (e.g. 개념서 and 수능특강)."""

    __tablename__ = "math_v2_student_textbooks"
    __table_args__ = (UniqueConstraint("student_id", "textbook_id", name="uq_math_v2_student_textbook"),)

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    textbook_id = Column(Integer, ForeignKey("math_v2_textbooks.id"), nullable=False, index=True)
    role = Column(String(10), nullable=False, default="main")  # main (주교재) | sub (부교재)
    position = Column(Integer, nullable=False, default=0)
    is_active = Column(Boolean, nullable=False, default=True)  # false = 다 끝낸 교재
    started_on = Column(Date, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    textbook = relationship("Textbook")


class AssignmentTextbook(Base):
    """Which part of a textbook a homework covers."""

    __tablename__ = "math_v2_assignment_textbooks"

    id = Column(Integer, primary_key=True, index=True)
    assignment_id = Column(Integer, ForeignKey("math_v2_assignments.id"), nullable=False, unique=True, index=True)
    textbook_id = Column(Integer, ForeignKey("math_v2_textbooks.id"), nullable=False, index=True)
    unit = Column(String(80), nullable=True)
    page_from = Column(Integer, nullable=True)
    page_to = Column(Integer, nullable=True)
    problems = Column(String(120), nullable=True)  # "12–30번, 35번"
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    textbook = relationship("Textbook", lazy="joined")


Assignment.textbook_ref = relationship(AssignmentTextbook, uselist=False, viewonly=True)
