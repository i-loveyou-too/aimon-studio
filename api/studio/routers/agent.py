"""Agent endpoints: plan (with a real preview) → execute (approved, via=agent) → undo."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from ..agent.llm import default_llm
from ..agent.planner import Context, make_plan
from ..auth import workspace_ctx
from ..modules.registry import ToolContext, ToolError, registry
from ..tools import runtime as rt
from .tools import _out, err

router = APIRouter(prefix="/w/{slug}/agent", tags=["agent"])


class PlanIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    project_id: Optional[UUID] = None
    page_id: Optional[str] = None
    now: Optional[datetime] = None  # for tests / replays


class StepIn(BaseModel):
    tool: str
    input: Dict[str, Any] = {}
    title: str = ""


class ExecIn(BaseModel):
    text: str = Field(default="", max_length=2000)
    steps: List[StepIn] = Field(min_length=1, max_length=30)


def _agent(ctx: ToolContext) -> ToolContext:
    ctx.via = "agent"  # the agent acts with the caller's role, nothing more
    return ctx


@router.post("/plan")
def plan(d: PlanIn, ctx: ToolContext = Depends(workspace_ctx)):
    ctx = _agent(ctx)
    p = make_plan(ctx, d.text, Context(project_id=d.project_id, page_id=d.page_id, now=d.now), llm=default_llm())
    body: Dict[str, Any] = {
        "text": p.text, "understood": p.understood, "summary": p.summary, "source": p.source, "questions": p.questions,
        "steps": [{"tool": s.tool, "input": s.input, "title": s.title,
                   "risk": registry.tools[s.tool].risk if s.tool in registry.tools else None} for s in p.steps],
        "preview": [], "error": None,
    }
    if p.steps:
        try:
            body["preview"] = [_out(o) for o in rt.preview(ctx, p.calls())]
        except ToolError as e:
            body["error"] = {"code": e.code, "message": str(e)}
    ctx.db.rollback()
    return body


@router.post("/execute")
def execute(d: ExecIn, ctx: ToolContext = Depends(workspace_ctx)):
    ctx = _agent(ctx)
    try:
        # the person pressed "실행" on the plan card: that is the approval for every step shown on it
        res = rt.execute(ctx, [rt.Call(s.tool, s.input) for s in d.steps], approved=True, note=d.text)
        ctx.db.commit()
        return {"results": [_out(o) for o in res], "run_ids": [str(o.run_id) for o in res if o.run_id]}
    except ToolError as e:
        ctx.db.commit()
        return err(e)
