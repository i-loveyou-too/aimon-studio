"""One endpoint family for every action: the UI calls the same tools the agent and flows call."""

from __future__ import annotations

from typing import Any, Dict, List
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from ..auth import workspace_ctx
from ..models import Account, ToolRun
from ..modules.registry import ToolContext, ToolError, registry
from ..tools import runtime as rt

router = APIRouter(prefix="/w/{slug}", tags=["tools"])


class CallIn(BaseModel):
    tool: str
    input: Dict[str, Any] = {}


class BatchIn(BaseModel):
    calls: List[CallIn] = Field(min_length=1, max_length=50)
    approved: bool = False
    preview: bool = False
    note: str = ""


class RunIn(BaseModel):
    input: Dict[str, Any] = {}
    approved: bool = False
    preview: bool = False


def err(e: ToolError) -> JSONResponse:
    return JSONResponse(status_code=e.status, content={"error": {"code": e.code, "message": str(e)}})


def _out(o: rt.Outcome) -> Dict[str, Any]:
    return {"tool": o.tool, "output": o.output, "summary": o.summary, "risk": o.risk,
            "run_id": str(o.run_id) if o.run_id else None, "undoable": bool(o.undo),
            "events": o.events}


def _do(ctx: ToolContext, calls: List[rt.Call], approved: bool, preview: bool, note: str = ""):
    try:
        if preview:
            res = rt.preview(ctx, calls)
            ctx.db.rollback()
            return {"preview": True, "results": [_out(o) for o in res],
                    "needs_approval": any(rt.needs_approval(registry.tool(c.tool), ctx.via) for c in calls)}
        res = rt.execute(ctx, calls, approved=approved, note=note)
        ctx.db.commit()
        return {"preview": False, "results": [_out(o) for o in res]}
    except ToolError as e:
        ctx.db.commit()  # keep the failure log
        return err(e)


@router.post("/tools/{name}")
def run_tool(name: str, d: RunIn, ctx: ToolContext = Depends(workspace_ctx)):
    return _do(ctx, [rt.Call(name, d.input)], d.approved, d.preview)


@router.post("/batch")
def run_batch(d: BatchIn, ctx: ToolContext = Depends(workspace_ctx)):
    return _do(ctx, [rt.Call(c.tool, c.input) for c in d.calls], d.approved, d.preview, d.note)


@router.post("/runs/{run_id}/undo")
def undo_run(run_id: UUID, ctx: ToolContext = Depends(workspace_ctx)):
    try:
        o = rt.undo(ctx, run_id)
        ctx.db.commit()
        return _out(o)
    except ToolError as e:
        ctx.db.rollback()
        return err(e)


class UndoManyIn(BaseModel):
    run_ids: List[UUID] = Field(min_length=1, max_length=50)


@router.post("/runs/undo")
def undo_many(d: UndoManyIn, ctx: ToolContext = Depends(workspace_ctx)):
    """Undo several runs (e.g. one agent plan) newest first, all or nothing."""
    try:
        sp = ctx.db.begin_nested()
        outs = [rt.undo(ctx, rid) for rid in reversed(d.run_ids)]
        sp.commit()
        ctx.db.commit()
        return {"results": [_out(o) for o in outs]}
    except ToolError as e:
        ctx.db.rollback()
        return err(e)


@router.get("/runs")
def list_runs(limit: int = 50, ctx: ToolContext = Depends(workspace_ctx)):
    if ctx.role not in ("owner", "teacher"):
        q = select(ToolRun, Account.name).outerjoin(Account, Account.id == ToolRun.actor_id).where(ToolRun.actor_id == ctx.actor_id)
    else:
        q = select(ToolRun, Account.name).outerjoin(Account, Account.id == ToolRun.actor_id)
    rows = ctx.db.execute(q.where(ToolRun.workspace_id == ctx.workspace_id)
                          .order_by(ToolRun.created_at.desc()).limit(min(limit, 200))).all()
    return {"runs": [{"id": str(r.id), "tool": r.tool, "via": r.via, "status": r.status, "actor": name,
                      "note": r.note, "error": r.error, "undoable": bool(r.undo) and r.status == "done",
                      "at": r.created_at.isoformat()} for r, name in rows]}
