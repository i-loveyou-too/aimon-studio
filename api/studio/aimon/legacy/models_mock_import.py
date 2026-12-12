"""AIMON 2.0 — 시험지 가져오기 (AI import) drafts.

A draft holds the uploaded PDFs, any pasted text, the analysis stages as they really happen,
and the question table the teacher edits. Nothing becomes a real 시험지 until the teacher
registers it, so a failed or half-checked analysis never reaches grading.
"""

from ..orm import Column, DateTime, ForeignKey, Integer, LargeBinary, String, Text, func
from ..orm import deferred, relationship

from .database import Base


class MockImport(Base):
    __tablename__ = "math_v2_mock_imports"

    id = Column(Integer, primary_key=True, index=True)
    # Who the paper is for. NULL = 공용 시험지. Never sent to Gemini.
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=True, index=True)
    scope = Column(String(10), nullable=False, default="student")  # student | common
    title = Column(String(120), nullable=True)
    status = Column(String(20), nullable=False, default="draft")  # draft | analyzing | ready | failed | done
    stages = Column(Text, nullable=True)  # JSON [{key, label, state, at, detail}]
    source_text = Column(Text, nullable=True)  # pasted text / table
    options = Column(Text, nullable=True)  # JSON {"use_ai": true, ...}
    meta = Column(Text, nullable=True)  # JSON {title, subject, held_on, kind, elective, question_count}
    questions = Column(Text, nullable=True)  # JSON list of editable rows
    notes = Column(Text, nullable=True)  # JSON list of things the analysis wants the teacher to know
    error = Column(String(300), nullable=True)
    exam_id = Column(Integer, ForeignKey("math_v2_mock_exams.id"), nullable=True)  # set once registered
    copied_from_exam_id = Column(Integer, nullable=True)
    ai_run_ids = Column(String(200), nullable=True)  # "12,15" — rows in math_v2_ai_runs
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    files = relationship("MockImportFile", back_populates="draft", cascade="all, delete-orphan", order_by="MockImportFile.id")


class MockImportFile(Base):
    """``purpose``: paper (시험지) | answer (정답지·해설지)."""

    __tablename__ = "math_v2_mock_import_files"

    id = Column(Integer, primary_key=True, index=True)
    import_id = Column(Integer, ForeignKey("math_v2_mock_imports.id"), nullable=False, index=True)
    purpose = Column(String(20), nullable=False)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False, index=True)
    data = deferred(Column(LargeBinary, nullable=False))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    draft = relationship("MockImport", back_populates="files")
