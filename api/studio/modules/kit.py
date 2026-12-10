"""Building blocks for record-based modules: standard create / update / delete / list / get tools
with versioning, undo, events and per-role visibility — so a module only declares its data model
and access rules.

Access model
  staff (owner/teacher/assistant): every record of the workspace
  student: records whose `subject_id` is their own student profile, or that they created
  parent:  records about their linked child (students.data.parent_account_ids), read only
"""

from __future__ import annotations
from ..josa import eul, iga, euro, repr_q

from typing import Any, Callable, Dict, List, Optional, Type
from uuid import UUID

from pydantic import BaseModel, Field, ValidationError, create_model

from ..models import Record
from . import records as R
from .registry import ALL, STAFF_ASSIST, Tool, ToolContext, ToolError, ToolResult

STAFF_ROLES = {"owner", "teacher", "assistant"}


# ---------------------------------------------------------------- who is who


def my_student_ids(ctx: ToolContext) -> List[UUID]:
    """Student profile records that belong to the caller (student: self; parent: children)."""
    if ctx.actor_id is None:
        return []
    cache = getattr(ctx, "_mine", None)
    if cache is not None:
        return cache
    rows = R.listing(ctx, "students", "student")
    me = str(ctx.actor_id)
    if ctx.role == "student":
        ids = [r.id for r in rows if r.data.get("account_id") == me]
    elif ctx.role == "parent":
        ids = [r.id for r in rows if me in (r.data.get("parent_account_ids") or [])]
    else:
        ids = []
    setattr(ctx, "_mine", ids)
    return ids


def can_see(ctx: ToolContext, r: Record) -> bool:
    if ctx.role in STAFF_ROLES:
        return True
    if ctx.role == "student":
        return r.created_by == ctx.actor_id or (r.subject_id is not None and r.subject_id in my_student_ids(ctx))
    if ctx.role == "parent":
        return r.subject_id is not None and r.subject_id in my_student_ids(ctx)
    return False


def can_edit(ctx: ToolContext, r: Optional[Record], subject_id: Optional[UUID], *, student_may: str) -> bool:
    """student_may: 'none' | 'own' (records they created) | 'subject' (records about them, e.g. tick own checklist)."""
    if ctx.role in STAFF_ROLES:
        return True
    if ctx.role != "student" or student_may == "none":
        return False
    mine = my_student_ids(ctx)
    if r is None:  # creating
        return subject_id is None or subject_id in mine
    if r.created_by == ctx.actor_id:
        return True
    return student_may == "subject" and r.subject_id is not None and r.subject_id in mine


def require(ok: bool, what: str = "이 항목") -> None:
    if not ok:
        raise ToolError(f"{what}에 대한 권한이 없어요.", code="forbidden", status=403)


def subject_check(ctx: ToolContext, subject_id: Optional[UUID]) -> None:
    """subject_id must be a live student profile of this workspace."""
    if subject_id is None:
        return
    r = ctx.db.get(Record, subject_id)
    if r is None or r.workspace_id != ctx.workspace_id or r.module_id != "students" or r.deleted_at is not None:
        raise ToolError("학생을 찾을 수 없어요.", code="not_found", status=404)


def validate(model: Type[BaseModel], data: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return model.model_validate(data).model_dump(mode="json")
    except ValidationError as e:
        raise ToolError(f"입력이 올바르지 않아요: {e.errors(include_url=False)}", code="bad_input", status=422)


# ---------------------------------------------------------------- standard tools


class IdIn(BaseModel):
    id: UUID


class ListIn(BaseModel):
    subject_id: Optional[UUID] = None
    limit: int = Field(default=200, ge=1, le=1000)


def crud(module: str, kind: str, label: str, Data: Type[BaseModel], *, student_may: str = "none",
         subject_field: Optional[str] = "student_id", read_roles=ALL, write_roles=None,
         sort_key: Optional[Callable[[Dict[str, Any]], Any]] = None,
         on_create: Optional[Callable[[ToolContext, Record], None]] = None,
         on_update: Optional[Callable[[ToolContext, Record], None]] = None) -> Dict[str, Tool]:
    """Returns {"create","update","delete","list","get"} tools for one record kind.

    `subject_field` names the field in Data that points at a student profile (stored as subject_id)."""
    write_roles = write_roles or (STAFF_ASSIST | ({"student"} if student_may != "none" else set()))

    def subject_of(data: Dict[str, Any]) -> Optional[UUID]:
        v = data.get(subject_field) if subject_field else None
        return UUID(str(v)) if v else None

    CreateIn = create_model(f"{module}_{kind}_CreateIn", __base__=Data)
    UpdateIn = create_model(f"{module}_{kind}_UpdateIn", id=(UUID, ...), changes=(Dict[str, Any], ...),
                            version=(Optional[int], None))

    def create(ctx: ToolContext, d: BaseModel) -> ToolResult:
        data = d.model_dump(mode="json")
        sid = subject_of(data)
        subject_check(ctx, sid)
        if ctx.role == "student" and sid is None and subject_field:
            mine = my_student_ids(ctx)
            if mine:  # a student's own item is about themselves
                sid = mine[0]
                data[subject_field] = str(sid)
        require(can_edit(ctx, None, sid, student_may=student_may), label)
        r = R.create(ctx, module, kind, data, subject_id=sid)
        if on_create:
            on_create(ctx, r)
        ctx.emit(f"{module}.{kind}_created", id=str(r.id), subject_id=str(sid) if sid else None)
        return ToolResult(R.out(r), f"{eul(label)} 만들어요.",
                          {"tool": f"{module}.{kind}_delete", "input": {"id": str(r.id)}})

    def update(ctx: ToolContext, d: BaseModel) -> ToolResult:
        r = R.get(ctx, module, kind, d.id)
        require(can_see(ctx, r) and can_edit(ctx, r, r.subject_id, student_may=student_may), label)
        merged = validate(Data, {**r.data, **d.changes})
        sid = subject_of(merged)
        if sid != r.subject_id:
            subject_check(ctx, sid)
            require(can_edit(ctx, None, sid, student_may=student_may), label)
            r.subject_id = sid
        before = R.update(ctx, r, merged, expected_version=d.version)
        if on_update:
            on_update(ctx, r)
        ctx.emit(f"{module}.{kind}_updated", id=str(r.id), changes=list(d.changes))
        return ToolResult(R.out(r), f"{eul(label)} 고쳐요.",
                          {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})

    def delete(ctx: ToolContext, d: IdIn) -> ToolResult:
        r = R.get(ctx, module, kind, d.id)
        require(can_see(ctx, r) and can_edit(ctx, r, r.subject_id, student_may="own" if student_may != "none" else "none"), label)
        before = R.delete(ctx, r)
        ctx.emit(f"{module}.{kind}_deleted", id=str(r.id))
        return ToolResult({"id": str(r.id)}, f"{eul(label)} 지워요.",
                          {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})

    def listing(ctx: ToolContext, d: ListIn) -> ToolResult:
        rows = [r for r in R.listing(ctx, module, kind, subject_id=d.subject_id, limit=d.limit) if can_see(ctx, r)]
        items = [R.out(r) for r in rows]
        if sort_key:
            items.sort(key=sort_key)
        return ToolResult({"items": items})

    def get(ctx: ToolContext, d: IdIn) -> ToolResult:
        r = R.get(ctx, module, kind, d.id)
        require(can_see(ctx, r), label)
        return ToolResult(R.out(r))

    n = f"{module}.{kind}"
    return {
        "create": Tool(f"{n}_create", f"{label} 만들기", f"Create a {kind}.", CreateIn, "reversible", frozenset(write_roles), create),
        "update": Tool(f"{n}_update", f"{label} 고치기", f"Change fields of a {kind} (partial `changes`).", UpdateIn,
                       "reversible", frozenset(write_roles), update),
        "delete": Tool(f"{n}_delete", f"{label} 지우기", f"Delete a {kind} (restorable).", IdIn, "reversible",
                       frozenset(write_roles), delete),
        "list": Tool(f"{n}_list", f"{label} 목록", f"List {kind}s visible to the caller.", ListIn, "read", frozenset(read_roles), listing),
        "get": Tool(f"{n}_get", f"{label} 보기", f"One {kind}.", IdIn, "read", frozenset(read_roles), get),
    }


def events_for(module: str, kind: str) -> List[str]:
    return [f"{module}.{kind}_created", f"{module}.{kind}_updated", f"{module}.{kind}_deleted"]
