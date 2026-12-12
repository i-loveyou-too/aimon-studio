"""The AIMON 1.0 tables the 2.x code touches. Student is the STUDIO `students.student` record itself."""

from ..orm import Boolean, Column, Date, DateTime, ForeignKey, Integer, String, func, relationship
from .database import Base


class Student(Base):
    __tablename__ = "math_students"
    _rec_module = "students"
    _rec_kind = "student"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    phone = Column(String(20), unique=True, index=True, nullable=False)
    grade = Column(String(20), nullable=False)
    korean_elective = Column(String(30), nullable=True)
    math_elective = Column(String(30), nullable=True)
    inquiry_subject_1 = Column(String(30), nullable=True)
    inquiry_subject_2 = Column(String(30), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Admin:
    """The signed-in STUDIO staff member, shaped like the 1.0 admin row (id, username)."""

    def __init__(self, id: int, username: str):
        self.id, self.username = id, username


class StudentSession(Base):
    """Kept so the 2.x code that revokes student sessions still runs; STUDIO sessions are revoked separately."""

    __tablename__ = "student_sessions"
    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id", ondelete="CASCADE"), nullable=False)
    token_hash = Column(String(64), nullable=False, unique=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    last_used_at = Column(DateTime(timezone=True), nullable=True)
    revoked_at = Column(DateTime(timezone=True), nullable=True)


class StudentLessonSchedule(Base):
    """정규 반복 수업 규칙 (Asia/Seoul 기준). 요일 하나당 한 레코드."""

    __tablename__ = "student_lesson_schedules"
    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    title = Column(String(200), nullable=True)
    weekday = Column(Integer, nullable=False)
    start_time = Column(String(5), nullable=False)
    end_time = Column(String(5), nullable=False)
    timezone = Column(String(50), nullable=False, default="Asia/Seoul")
    effective_start_date = Column(Date, nullable=False)
    effective_end_date = Column(Date, nullable=True)
    location = Column(String(200), nullable=True)
    memo = Column(String(500), nullable=True)
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class StudentLessonEvent(Base):
    """실제 날짜별 수업 및 예외(일회성/보강/취소/변경)."""

    __tablename__ = "student_lesson_events"
    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    schedule_id = Column(Integer, ForeignKey("student_lesson_schedules.id", ondelete="SET NULL"), nullable=True)
    event_date = Column(Date, nullable=False, index=True)
    start_time = Column(String(5), nullable=False)
    end_time = Column(String(5), nullable=False)
    timezone = Column(String(50), nullable=False, default="Asia/Seoul")
    event_type = Column(String(20), nullable=False, default="regular")
    status = Column(String(20), nullable=False, default="scheduled")
    title = Column(String(200), nullable=True)
    location = Column(String(200), nullable=True)
    memo = Column(String(500), nullable=True)
    original_event_id = Column(Integer, ForeignKey("student_lesson_events.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    student = relationship("Student")
    schedule = relationship("StudentLessonSchedule")
