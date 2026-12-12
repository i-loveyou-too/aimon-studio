"""ORM models. Tenant tables (everything with `workspace_id`) are guarded by RLS in the migrations."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Identity,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def new_id() -> uuid.UUID:
    return uuid.uuid4()


UUIDPK = UUID(as_uuid=True)


class Account(Base):
    __tablename__ = "accounts"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class AuthSession(Base):
    __tablename__ = "auth_sessions"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class Workspace(Base):
    """A teacher's channel (kind=channel) or a student's personal space (kind=personal)."""

    __tablename__ = "workspaces"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(20), nullable=False, default="channel")
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id"), nullable=False)
    plan: Mapped[str] = mapped_column(String(20), nullable=False, default="free", server_default="free")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (UniqueConstraint("workspace_id", "account_id"),)
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    role: Mapped[str] = mapped_column(String(20), nullable=False)  # owner|teacher|assistant|student|parent
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class Project(Base):
    """One education system (a set of pages, modules and flows) described by a versioned spec."""

    __tablename__ = "projects"
    __table_args__ = (UniqueConstraint("workspace_id", "slug"),)
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    slug: Mapped[str] = mapped_column(String(40), nullable=False)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    current_rev: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    published_rev: Mapped[Optional[int]] = mapped_column(Integer)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)
    archived_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class SpecVersion(Base):
    """Every change to a project's spec is a new row: the full spec, the patch that made it and its inverse."""

    __tablename__ = "spec_versions"
    __table_args__ = (UniqueConstraint("project_id", "rev"),)
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    rev: Mapped[int] = mapped_column(Integer, nullable=False)
    spec: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    ops: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    message: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    author_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("accounts.id"))
    via: Mapped[str] = mapped_column(String(20), nullable=False, default="ui")  # ui|agent|flow|api|system
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class ModuleInstall(Base):
    __tablename__ = "module_installs"
    __table_args__ = (UniqueConstraint("workspace_id", "module_id"),)
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    module_id: Mapped[str] = mapped_column(String(40), nullable=False)
    version: Mapped[str] = mapped_column(String(20), nullable=False)
    settings: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    installed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class Record(Base):
    """Module data (calendar events, checklists, memos, timers, students …) as typed JSON documents.

    Each module validates `data` with its own schema; `version` is bumped on every change and the
    previous data is kept in RecordHistory, so any record can be rolled back."""

    __tablename__ = "records"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    module_id: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("accounts.id"))
    subject_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDPK, index=True)  # e.g. the student record it is about
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    n: Mapped[int] = mapped_column(BigInteger, Identity(), unique=True)  # short id for the AIMON 2.x compatibility API


class RecordHistory(Base):
    __tablename__ = "record_history"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    record_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("records.id", ondelete="CASCADE"), index=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    deleted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    run_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDPK)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class ToolRun(Base):
    """Every tool call — from the UI, the agent or a flow — with its input, result, check and undo."""

    __tablename__ = "tool_runs"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    actor_id: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("accounts.id"))
    via: Mapped[str] = mapped_column(String(20), nullable=False, default="ui")
    tool: Mapped[str] = mapped_column(String(80), nullable=False)
    input: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    output: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(20), nullable=False)  # done|failed|undone
    undo: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)  # {"tool": ..., "input": ...}
    error: Mapped[Optional[str]] = mapped_column(Text)
    note: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    undone_by: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDPK)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)


class StoredFile(Base):
    """Uploaded or generated files (question images, PDFs). Bytes live in the storage backend, not the DB."""

    __tablename__ = "files"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    mime: Mapped[str] = mapped_column(String(100), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    key: Mapped[str] = mapped_column(String(300), nullable=False)  # storage key
    audience: Mapped[str] = mapped_column(String(20), nullable=False, default="staff")  # staff | members
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("accounts.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    n: Mapped[int] = mapped_column(BigInteger, Identity(), unique=True)


class FlowRun(Base):
    """One run of an automation (spec.flows[*]): what started it, each step's result, and approval waits."""

    __tablename__ = "flow_runs"
    __table_args__ = (UniqueConstraint("workspace_id", "dedupe_key", name="uq_flow_runs_dedupe"),)
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    flow_id: Mapped[str] = mapped_column(String(60), nullable=False)
    flow_name: Mapped[str] = mapped_column(String(80), nullable=False, default="")
    rev: Mapped[int] = mapped_column(Integer, nullable=False)
    trigger: Mapped[str] = mapped_column(String(20), nullable=False)  # manual|schedule|event
    event: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    status: Mapped[str] = mapped_column(String(20), nullable=False)  # done|failed|waiting|skipped|rejected
    steps: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    waiting: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)  # {"index": i, "calls": [...], "scope": {...}}
    dedupe_key: Mapped[Optional[str]] = mapped_column(String(120))
    started_by: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("accounts.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))


class Template(Base):
    """A reusable system: a project spec without the channel's data, plus the modules it needs.
    visibility private = this channel only; public = every channel can start from it (read-only for them)."""

    __tablename__ = "templates"
    id: Mapped[uuid.UUID] = mapped_column(UUIDPK, primary_key=True, default=new_id)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str] = mapped_column(String(300), nullable=False, default="")
    visibility: Mapped[str] = mapped_column(String(20), nullable=False, default="private")
    spec: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    modules: Mapped[list[Any]] = mapped_column(JSONB, nullable=False, default=list)
    source_project_id: Mapped[Optional[uuid.UUID]] = mapped_column(UUIDPK)
    created_by: Mapped[Optional[uuid.UUID]] = mapped_column(ForeignKey("accounts.id"))
    uses: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now_utc)
    deleted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
