"""AIMON 2.0 — 과제 AI 일괄 등록 drafts (migration 041).

A draft holds the pasted text or photos, the real analysis stages, and the editable list of
homework. Nothing becomes an assignment until the teacher registers the reviewed list, and the
ids created are stored so the same draft can never create them twice.
"""

from ..orm import Column, DateTime, ForeignKey, Integer, LargeBinary, String, Text, func
from ..orm import deferred, relationship

from .database import Base


class AssignmentImport(Base):
    __tablename__ = "math_v2_assignment_imports"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("math_students.id"), nullable=False, index=True)
    status = Column(String(20), nullable=False, default="draft")  # draft | analyzing | ready | failed | done
    stages = Column(Text, nullable=True)  # JSON [{key, label, state, detail, at}]
    source_text = Column(Text, nullable=True)
    items = Column(Text, nullable=True)  # JSON list of editable homework rows
    notes = Column(Text, nullable=True)  # JSON list
    error = Column(String(300), nullable=True)
    created_ids = Column(Text, nullable=True)  # JSON list of assignment ids once registered
    ai_run_ids = Column(String(200), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)

    files = relationship("AssignmentImportFile", back_populates="draft", cascade="all, delete-orphan", order_by="AssignmentImportFile.id")


class AssignmentImportFile(Base):
    __tablename__ = "math_v2_assignment_import_files"

    id = Column(Integer, primary_key=True, index=True)
    import_id = Column(Integer, ForeignKey("math_v2_assignment_imports.id"), nullable=False, index=True)
    file_name = Column(String(200), nullable=False)
    content_type = Column(String(100), nullable=False)
    size = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False, index=True)
    data = deferred(Column(LargeBinary, nullable=False))
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    draft = relationship("AssignmentImport", back_populates="files")
