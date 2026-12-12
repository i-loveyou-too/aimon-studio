"""AIMON 2.0 — 모의고사 (mock exam) data model.

Every table is new (``math_v2_mock_*``) so ``Base.metadata.create_all`` can add them to the
deployed database without touching existing tables. A mock exam is always homework: each
attempt hangs off a regular ``math_v2_assignments`` row through ``MockTask``.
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
    UniqueConstraint,
    func,
)
from ..orm import deferred, relationship

from .database import Base
from .models_v2 import Assignment


class MockExam(Base):
    """A paper: 평가원·교육청·수능·사설 or a class-made 실전 모의고사. Shared by every student."""

    __tablename__ = "math_v2_mock_exams"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String(120), nullable=False, index=True)
    held_on = Column(Date, nullable=True)  # 시행일
    kind = Column(String(20), nullable=False, default="private")  # official | private | class
    subject = Column(String(30), nullable=False, default="수학")
    elective = Column(String(30), nullable=True)  # 확률과 통계 | 미적분 | 기하
    grade_cuts = Column(String(80), nullable=True)  # "84,76,68,58,47,36,26,18" raw-score floor for 1..8등급
    memo = Column(String(300), nullable=True)
    # 개인 맞춤 시험지: only this student can be given it or open its files. NULL = 공용.
    owner_student_id = Column(Integer, ForeignKey("math_students.id"), nullable=True, index=True)
    source = Column(String(20), nullable=True)  # manual | import | record
    record_only = Column(Boolean, nullable=False, default=False, server_default="false")  # 성적만 기록 (no paper)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    questions = relationship(
        "MockQuestion", back_populates="exam", cascade="all, delete-orphan", order_by="MockQuestion.no"
    )


class MockQuestion(Base):
    __tablename__ = "math_v2_mock_questions"
    __table_args__ = (UniqueConstraint("exam_id", "no", name="uq_math_v2_mock_question_no"),)

    id = Column(Integer, primary_key=True, index=True)
    exam_id = Column(Integer, ForeignKey("math_v2_mock_exams.id"), nullable=False, index=True)
    no = Column(Integer, nullable=False)
    answer = Column(Text, nullable=False)  # "" when not known yet; essay answers may be long
    # verified: used for auto grading. unverified: shown as 확인 필요 and never graded automatically.
    answer_status = Column(String(12), nullable=False, default="verified", server_default="verified")
    form = Column(String(10), nullable=False, default="choice")  # choice (①–⑤) | short (단답형) | essay (서술형)
    points = Column(Integer, nullable=False, default=3)  # 0 when points_known is false
    points_known = Column(Boolean, nullable=False, default=True, server_default="true")
    area = Column(String(30), nullable=True)  # 수학Ⅰ | 수학Ⅱ | 확률과 통계 ...
    unit = Column(Text, nullable=True, index=True)  # 단원 — used to link similar questions
    qtype = Column(Text, nullable=True)  # 유형 tag, free text
    public_rate = Column(Integer, nullable=True)  # 공식 정답률 % when the exam publishes one
    big_unit = Column(Text, nullable=True)  # 대단원 (unit holds 소단원)
    concept = Column(Text, nullable=True)  # 핵심 개념
    difficulty = Column(String(10), nullable=True)  # 예상 난이도: 하 | 중 | 상 | 최상
    source_note = Column(Text, nullable=True)  # 시험지에 적힌 출처

    exam = relationship("MockExam", back_populates="questions")


class MockTask(Base):
    """What the teacher asked for when the exam was handed out as homework."""

    __tablename__ = "math_v2_mock_tasks"

    id = Column(Integer, primary_key=True, index=True)
    assignment_id = Column(Integer, ForeignKey("math_v2_assignments.id"), nullable=False, unique=True, index=True)
    exam_id = Column(Integer, ForeignKey("math_v2_mock_exams.id"), nullable=True, index=True)
    result_modes = Column(String(40), nullable=False, default="answers")  # answers,score,files
    note_mode = Column(String(20), nullable=False, default="none")  # required | optional | none
    note_scope = Column(String(20), nullable=False, default="wrong")  # wrong | picked
    note_items = Column(String(120), nullable=True)  # "14,21,29" when note_scope == picked
    result_due_at = Column(DateTime(timezone=True), nullable=False)
    note_due_at = Column(DateTime(timezone=True), nullable=True)

    exam = relationship("MockExam")


class MockAttempt(Base):
    """One student's sitting of one exam. Quick and detailed input land on the same row."""

    __tablename__ = "math_v2_mock_attempts"
    __table_args__ = (UniqueConstraint("exam_id", "student_id", name="uq_math_v2_mock_attempt"),)

    id = Column(Integer, primary_key=True, index=True)
    exam_id = Column(Integer, ForeignKey("math_v2_mock_exams.id"), nullable=False, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    assignment_id = Column(Integer, ForeignKey("math_v2_assignments.id"), nullable=True, unique=True)

    answers = Column(Text, nullable=True)  # JSON {"1": "3", "22": "17"}
    recorded_wrong = Column(Text, nullable=True)  # 성적만 기록: "3,14,21" wrong numbers typed by the teacher
    reported_score = Column(Integer, nullable=True)  # 빠른 입력: 원점수
    reported_grade = Column(Integer, nullable=True)
    std_score = Column(Integer, nullable=True)
    percentile = Column(Integer, nullable=True)
    minutes = Column(Integer, nullable=True)  # 풀이 시간

    status = Column(String(20), nullable=False, default="draft")  # draft | submitted | resubmit | confirmed
    result_submitted_at = Column(DateTime(timezone=True), nullable=True)
    note_submitted_at = Column(DateTime(timezone=True), nullable=True)

    final_score = Column(Integer, nullable=True)  # fixed by the teacher at confirm
    final_grade = Column(Integer, nullable=True)
    confirmed_at = Column(DateTime(timezone=True), nullable=True)
    confirmed_by = Column(String(100), nullable=True)

    is_shared = Column(Boolean, nullable=False, default=False)  # 학생·학부모 공개 — separate approval
    shared_at = Column(DateTime(timezone=True), nullable=True)
    teacher_note = Column(Text, nullable=True)  # shown to student and parent once shared
    private_memo = Column(Text, nullable=True)  # teacher only

    version = Column(Integer, nullable=False, default=1)  # optimistic lock
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    exam = relationship("MockExam")
    notes = relationship("MockNote", back_populates="attempt", cascade="all, delete-orphan", order_by="MockNote.no")
    files = relationship("MockFile", back_populates="attempt", cascade="all, delete-orphan", order_by="MockFile.id")


class MockNote(Base):
    """오답노트 one card per question. Typing is optional — a photo of a paper note counts too."""

    __tablename__ = "math_v2_mock_notes"
    __table_args__ = (UniqueConstraint("attempt_id", "no", name="uq_math_v2_mock_note_no"),)

    id = Column(Integer, primary_key=True, index=True)
    attempt_id = Column(Integer, ForeignKey("math_v2_mock_attempts.id"), nullable=False, index=True)
    no = Column(Integer, nullable=False)
    cause = Column(String(20), nullable=True)  # concept | calc | reading | time | etc
    first_try = Column(Text, nullable=True)  # 처음 풀이
    error_point = Column(Text, nullable=True)  # 오류 지점
    right_way = Column(Text, nullable=True)  # 올바른 접근
    retry = Column(String(10), nullable=True)  # ok | help
    teacher_check = Column(Text, nullable=True)  # 림쌤 한 줄 첨삭
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    attempt = relationship("MockAttempt", back_populates="notes")


class MockFile(Base):
    """Uploaded PDF or photo. ``purpose``: result | note (attempt files) or paper | solution (exam files)."""

    __tablename__ = "math_v2_mock_files"

    id = Column(Integer, primary_key=True, index=True)
    attempt_id = Column(Integer, ForeignKey("math_v2_mock_attempts.id"), nullable=True, index=True)
    exam_id = Column(Integer, ForeignKey("math_v2_mock_exams.id"), nullable=True, index=True)
    purpose = Column(String(20), nullable=False)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    data = deferred(Column(LargeBinary, nullable=False))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    submitted_at = Column(DateTime(timezone=True), nullable=True)
    submitted_by = Column(String(20), nullable=False, server_default="student")

    attempt = relationship("MockAttempt", back_populates="files")


class MockHistory(Base):
    """Changes made after a score was confirmed, kept for the record."""

    __tablename__ = "math_v2_mock_history"

    id = Column(Integer, primary_key=True, index=True)
    attempt_id = Column(Integer, ForeignKey("math_v2_mock_attempts.id"), nullable=False, index=True)
    actor = Column(String(100), nullable=False)
    what = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# Read-side links from the existing assignment row. No column is added to math_v2_assignments.
Assignment.mock_task = relationship(MockTask, uselist=False, viewonly=True)
Assignment.mock_attempt = relationship(MockAttempt, uselist=False, viewonly=True)
