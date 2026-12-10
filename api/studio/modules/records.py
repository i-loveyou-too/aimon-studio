"""Shared storage for module data: every change bumps `version` and keeps the previous data,
so a module tool's undo is simply "restore record X to version N" (core tool `core.record_restore`)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import select

from ..models import Record, RecordHistory, now_utc
from .registry import ToolContext, ToolError


def _snapshot(ctx: ToolContext, r: Record) -> None:
    ctx.db.add(RecordHistory(workspace_id=r.workspace_id, record_id=r.id, version=r.version, data=r.data,
                             deleted=r.deleted_at is not None, run_id=ctx.run_id))


def create(ctx: ToolContext, module: str, kind: str, data: Dict[str, Any], subject_id: Optional[UUID] = None) -> Record:
    r = Record(workspace_id=ctx.workspace_id, module_id=module, kind=kind, data=data, version=1,
               created_by=ctx.actor_id, subject_id=subject_id)
    ctx.db.add(r)
    ctx.db.flush()
    return r


def get(ctx: ToolContext, module: str, kind: str, rid: UUID, *, include_deleted: bool = False) -> Record:
    r = ctx.db.get(Record, rid)
    if r is None or r.workspace_id != ctx.workspace_id or r.module_id != module or r.kind != kind:
        raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
    if r.deleted_at is not None and not include_deleted:
        raise ToolError("삭제된 항목이에요.", code="deleted", status=404)
    return r


def update(ctx: ToolContext, r: Record, data: Dict[str, Any], *, expected_version: Optional[int] = None) -> int:
    """Replace data. Returns the version before the change (for undo)."""
    if expected_version is not None and expected_version != r.version:
        raise ToolError("다른 곳에서 먼저 바뀌었어요. 새로 불러온 뒤 다시 해 주세요.", code="conflict", status=409)
    _snapshot(ctx, r)
    before = r.version
    r.data = data
    r.version += 1
    r.updated_at = now_utc()
    ctx.db.flush()
    return before


def delete(ctx: ToolContext, r: Record) -> int:
    _snapshot(ctx, r)
    before = r.version
    r.deleted_at = now_utc()
    r.version += 1
    r.updated_at = now_utc()
    ctx.db.flush()
    return before


def restore(ctx: ToolContext, rid: UUID, version: int) -> Record:
    r = ctx.db.get(Record, rid)
    if r is None or r.workspace_id != ctx.workspace_id:
        raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
    if version == r.version:
        return r
    h = ctx.db.execute(
        select(RecordHistory).where(RecordHistory.record_id == rid, RecordHistory.version == version)
    ).scalar_one_or_none()
    if h is None:
        raise ToolError(f"{version}번째 버전이 없어요.", code="not_found", status=404)
    _snapshot(ctx, r)
    r.data = h.data
    r.deleted_at = now_utc() if h.deleted else None
    r.version += 1
    r.updated_at = now_utc()
    ctx.db.flush()
    return r


def listing(ctx: ToolContext, module: str, kind: str, *, subject_id: Optional[UUID] = None, limit: int = 500) -> List[Record]:
    q = select(Record).where(Record.workspace_id == ctx.workspace_id, Record.module_id == module, Record.kind == kind,
                             Record.deleted_at.is_(None))
    if subject_id is not None:
        q = q.where(Record.subject_id == subject_id)
    return list(ctx.db.execute(q.order_by(Record.created_at).limit(limit)).scalars())


def out(r: Record) -> Dict[str, Any]:
    return {"id": str(r.id), "version": r.version, "subject_id": str(r.subject_id) if r.subject_id else None, **r.data}
