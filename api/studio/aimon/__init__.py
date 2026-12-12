"""AIMON 2.x on STUDIO: the existing AIMON screens (frontend/app/v2) run unchanged against these routers.

The routers in `legacy/` are the AIMON 2.x backend modules carried over almost line for line; their models are
mapped onto STUDIO records (module `aimon`, kind = table name) by `orm.py`, so every row lives in the workspace with
RLS, history and undo. `mount(app)` adds them under /v2 plus the small set of login endpoints the 2.x screens call.
"""

from __future__ import annotations

from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel

from ..modules import records as R
from ..modules.registry import BlockDef, Module, ToolContext, ToolError, ToolResult, registry, tool, STAFF_ASSIST
from ..models import Record


class RestoreItem(BaseModel):
    record_id: UUID
    version: Optional[int] = None  # None: the request created it, so undo deletes it


class RestoreIn(BaseModel):
    items: List[RestoreItem]


@tool("aimon.restore", "AIMON 화면 작업 되돌리기", "Put back every record an AIMON screen action changed.",
      RestoreIn, "reversible", STAFF_ASSIST, flow=False)
def restore(ctx: ToolContext, d: RestoreIn) -> ToolResult:
    befores = []
    for it in d.items:
        r = ctx.db.get(Record, it.record_id)
        if r is None or r.workspace_id != ctx.workspace_id:
            raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
        if it.version is None:
            if r.deleted_at is None:
                befores.append({"record_id": str(r.id), "version": r.version})
                R.delete(ctx, r)
            continue
        befores.append({"record_id": str(r.id), "version": r.version})
        R.restore(ctx, it.record_id, it.version)
    return ToolResult({"count": len(d.items)}, f"AIMON 화면에서 바꾼 항목 {len(d.items)}개를 되돌려요.",
                      {"tool": "aimon.restore", "input": {"items": befores}})


class PartProps(BaseModel):
    title: Optional[str] = None


class AppProps(BaseModel):
    title: Optional[str] = None
    height: int = 860


ST = frozenset({"student"})
BLOCKS = [
    BlockDef("aimon.home_focus", "AIMON · 오늘 낼 과제와 D-DAY", ST, PartProps),
    BlockDef("aimon.week", "AIMON · 주간 캘린더", ST, PartProps),
    BlockDef("aimon.tasks", "AIMON · 진행 중인 과제", ST, PartProps),
    BlockDef("aimon.class_boards", "AIMON · 수업 자료실(판서)", ST, PartProps),
    BlockDef("aimon.student_app", "AIMON 학생 화면 전체", ST, AppProps),
    BlockDef("aimon.teacher_app", "AIMON 선생님 화면 전체", frozenset({"teacher"}), AppProps),
]

module = registry.register(Module(
    id="aimon", version="2.3.1", title="AIMON 화면", description="기존 AIMON 2.x 학생·학부모·선생님·CLASS 화면 (그대로 이식)",
    tools=[restore],
    blocks=BLOCKS,
))


def mount(app) -> None:
    from .legacy import (v2, v2_ai, v2_assign, v2_assignment_import, v2_assist, v2_calendar, v2_class, v2_dday,
                         v2_fixpatch, v2_mock, v2_mock_import, v2_reports, v2_students, v2_textbooks, v2_wrapup)
    from . import auth_compat

    for m in (v2, v2_reports, v2_mock, v2_dday, v2_fixpatch, v2_ai, v2_textbooks, v2_mock_import, v2_calendar,
              v2_assign, v2_assignment_import, v2_assist, v2_wrapup, v2_class, v2_students):
        app.include_router(m.router)
    app.include_router(auth_compat.router)
