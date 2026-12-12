"""AIMON 2.2 — CLASS (수업 모드). Additive only: every table is new (migration 043).

What lives where:
- ClassSession       one 수업 모드 run for a 2.0 수업 기록 (math_v2_lessons). Timer and last position.
- ClassMaterial      오늘 수업 자료. Points at an existing file (제출본, 과제 자료, 모의고사 파일) by
                     (source_kind, source_id) — nothing is copied just by picking it.
- ClassFile          files that exist only because of CLASS: 수업 중 업로드, 사진→PDF, and the pinned copy
                     of an original once the teacher starts writing on it (so a later delete or replace of the
                     submission can never pull the page out from under a 판서). UNIQUE(student_id, sha256).
- ClassBoard         판서 문서. One per student + original, continued from lesson to lesson.
                     ``layout`` orders original pages and inserted pages; the original bytes never change.
- ClassBoardPage     필기 per page, stored apart from the original (vector JSON in page units).
- ClassBoardVersion  what the student sees: a frozen snapshot taken at 공개. Later writing never changes it.
- ClassUnresolved    미해결 문제, carried into the next lesson until resolved. Resolved rows are kept.

Nothing here has a private memo. The CLASS API never reads or returns one.
"""

from ..orm import Column, DateTime, ForeignKey, Integer, LargeBinary, String, Text, UniqueConstraint, func
from ..orm import deferred

from .database import Base


class ClassSession(Base):
    __tablename__ = "math_v2_class_sessions"

    id = Column(Integer, primary_key=True, index=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id", ondelete="SET NULL"), nullable=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    status = Column(String(20), nullable=False, default="live")  # live | ended | wrapped
    started_at = Column(DateTime(timezone=True), nullable=False)
    ended_at = Column(DateTime(timezone=True), nullable=True)
    paused_seconds = Column(Integer, nullable=False, default=0, server_default="0")
    paused_at = Column(DateTime(timezone=True), nullable=True)
    last_state = Column(Text, nullable=True)  # JSON {material_id, board_id, page_key, zoom, scroll}
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class ClassMaterial(Base):
    __tablename__ = "math_v2_class_materials"
    __table_args__ = (UniqueConstraint("session_id", "source_kind", "source_id", name="uq_math_v2_class_material"),)

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=False, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    source_kind = Column(String(30), nullable=False)  # submission | assignment_material | mock_file | class_file | board
    source_id = Column(Integer, nullable=False)
    board_id = Column(Integer, ForeignKey("math_v2_class_boards.id"), nullable=True, index=True)
    title = Column(String(200), nullable=False)
    position = Column(Integer, nullable=False, default=0, server_default="0")
    status = Column(String(20), nullable=False, default="planned")  # planned | in_progress | done | unresolved
    carried_from = Column(Integer, nullable=True)  # material id of an earlier session
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class ClassFile(Base):
    __tablename__ = "math_v2_class_files"
    __table_args__ = (UniqueConstraint("student_id", "sha256", name="uq_math_v2_class_file_sha"),)

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    origin = Column(String(20), nullable=False)  # upload | images_pdf | pinned
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False, index=True)
    data = deferred(Column(LargeBinary, nullable=False))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class ClassBoard(Base):
    __tablename__ = "math_v2_class_boards"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    base_file_id = Column(Integer, ForeignKey("math_v2_class_files.id"), nullable=True, index=True)  # NULL = 백지 판서
    source_kind = Column(String(30), nullable=True)  # where the original came from (for 이어하기)
    source_id = Column(Integer, nullable=True)
    layout = Column(Text, nullable=False)  # JSON [{key, src: base|blank|space, n?, size?, bg?, h?, hidden?}]
    rev = Column(Integer, nullable=False, default=1, server_default="1")
    created_session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=True)
    last_session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class ClassBoardPage(Base):
    __tablename__ = "math_v2_class_board_pages"
    __table_args__ = (UniqueConstraint("board_id", "page_key", name="uq_math_v2_class_board_page"),)

    id = Column(Integer, primary_key=True, index=True)
    board_id = Column(Integer, ForeignKey("math_v2_class_boards.id"), nullable=False, index=True)
    page_key = Column(String(40), nullable=False)
    ink = Column(Text, nullable=False)  # JSON {"v":1,"items":[...]}
    rev = Column(Integer, nullable=False, default=1, server_default="1")
    client_id = Column(String(64), nullable=True)  # last writer (tab), for idempotent re-sends
    session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=True)  # last session that wrote
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class ClassBoardVersion(Base):
    __tablename__ = "math_v2_class_board_versions"

    id = Column(Integer, primary_key=True, index=True)
    board_id = Column(Integer, ForeignKey("math_v2_class_boards.id"), nullable=False, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=True, index=True)
    lesson_id = Column(Integer, ForeignKey("math_v2_lessons.id", ondelete="SET NULL"), nullable=True, index=True)
    version_no = Column(Integer, nullable=False)
    title = Column(String(200), nullable=False)
    base_file_id = Column(Integer, ForeignKey("math_v2_class_files.id"), nullable=True)
    snapshot = Column(Text, nullable=False)  # JSON {layout, pages: {key: ink}}
    page_count = Column(Integer, nullable=False, default=0, server_default="0")
    published_at = Column(DateTime(timezone=True), nullable=False)
    unpublished_at = Column(DateTime(timezone=True), nullable=True)
    replaced_by = Column(Integer, nullable=True)


class ClassUnresolved(Base):
    __tablename__ = "math_v2_class_unresolved"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    board_id = Column(Integer, ForeignKey("math_v2_class_boards.id"), nullable=False, index=True)
    page_key = Column(String(40), nullable=False)
    question_no = Column(String(20), nullable=True)
    memo = Column(String(300), nullable=True)
    view = Column(Text, nullable=True)  # JSON {zoom, scroll_y}
    opened_session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=True)
    resolved_session_id = Column(Integer, ForeignKey("math_v2_class_sessions.id"), nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
