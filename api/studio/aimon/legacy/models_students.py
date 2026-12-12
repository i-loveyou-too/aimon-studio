"""AIMON 2.0 — what the teacher keeps about a student beyond the 1.0 account.

The account itself stays in 1.0's ``math_students`` (name, phone = login id, grade), so 1.0 and 2.0
keep sharing one login. Everything new lives in these 2.0 tables; ``math_students`` is not altered.
A student without a profile row counts as 재원 (active).
"""

from ..orm import Column, Date, DateTime, ForeignKey, Integer, String, Text, func

from .database import Base

STATUSES = ("active", "paused", "left")  # 재원 | 휴원 | 퇴원
STATUS_LABEL = {"active": "재원", "paused": "휴원", "left": "퇴원"}


class StudentProfile(Base):
    __tablename__ = "math_v2_student_profiles"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, unique=True, index=True)
    school = Column(String(60), nullable=True)
    parent_phone = Column(String(20), nullable=True)  # digits only
    started_on = Column(Date, nullable=True)  # 수업 시작일
    memo = Column(Text, nullable=True)  # teacher only
    status = Column(String(10), nullable=False, default="active", index=True)
    status_changed_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class StudentStatusLog(Base):
    """재원 / 휴원 / 퇴원 changes, kept for the record (재등록 included)."""

    __tablename__ = "math_v2_student_status_logs"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    from_status = Column(String(10), nullable=True)
    to_status = Column(String(10), nullable=False)
    note = Column(String(200), nullable=True)
    actor = Column(String(100), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
