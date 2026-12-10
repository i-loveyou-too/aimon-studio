"""FLOW module: run, watch and approve automations. The automations themselves live in spec.flows."""

from __future__ import annotations
from ..josa import eul, iga, euro, repr_q

from typing import Any, Dict, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import select

from ..flow import engine, recipes
from ..models import FlowRun
from .registry import STAFF, STAFF_ASSIST, Module, ToolContext, ToolError, ToolResult, registry, tool


class RunIn(BaseModel):
    project_id: UUID
    flow_id: str


@tool("flow.run", "자동화 지금 실행", "Run a flow now (manual trigger). Each step is logged and undoable on its own.",
      RunIn, "reversible", STAFF, flow=False)
def flow_run(ctx: ToolContext, d: RunIn) -> ToolResult:
    p, rev, f = engine.find_flow(ctx.db, ctx.workspace_id, d.project_id, d.flow_id)
    if f is None:
        raise ToolError("그런 자동화가 없어요.", code="not_found", status=404)
    if ctx.dry_run:  # preview: say what would happen, run nothing
        return ToolResult({"flow_id": f["id"], "steps": [s["tool"] for s in f.get("steps", [])]}, f"{eul(repr_q(f['name']))} 실행해요.")
    r = engine.start(ctx.db, ctx.workspace_id, p, rev, f, "manual", started_by=ctx.actor_id, depth=ctx.flow_depth + 1)
    return ToolResult(engine.run_out(r), _say(r))


def _say(r: FlowRun) -> str:
    done = sum(1 for s in r.steps if s["status"] == "done")
    if r.status == "waiting":
        return f"'{r.flow_name}': {done}단계 실행, '{r.waiting['title']}'은(는) 승인을 기다려요."
    if r.status == "failed":
        err = next((s.get("error") for s in reversed(r.steps) if s["status"] == "failed"), "")
        return f"'{r.flow_name}' 실행 중 멈췄어요: {err}"
    if r.status == "skipped":
        return f"'{r.flow_name}': 조건에 맞지 않아 아무것도 하지 않았어요."
    return f"'{r.flow_name}' {done}건 실행했어요."


class RunsIn(BaseModel):
    project_id: Optional[UUID] = None
    status: Optional[Literal["done", "failed", "waiting", "skipped", "rejected"]] = None
    limit: int = Field(default=30, ge=1, le=200)


@tool("flow.runs", "자동화 실행 기록", "Recent flow runs (newest first), with each step's result.", RunsIn, "read", STAFF_ASSIST)
def flow_runs(ctx: ToolContext, d: RunsIn) -> ToolResult:
    q = select(FlowRun).where(FlowRun.workspace_id == ctx.workspace_id)
    if d.project_id:
        q = q.where(FlowRun.project_id == d.project_id)
    if d.status:
        q = q.where(FlowRun.status == d.status)
    rows = ctx.db.execute(q.order_by(FlowRun.created_at.desc()).limit(d.limit)).scalars()
    return ToolResult({"runs": [engine.run_out(r) for r in rows]})


class IdIn(BaseModel):
    id: UUID


def _run(ctx: ToolContext, rid: UUID) -> FlowRun:
    r = ctx.db.get(FlowRun, rid)
    if r is None or r.workspace_id != ctx.workspace_id:
        raise ToolError("실행 기록을 찾을 수 없어요.", code="not_found", status=404)
    return r


@tool("flow.approve", "자동화 승인", "Approve the waiting (irreversible) step of a flow run and continue it.", IdIn,
      "irreversible", STAFF, flow=False)
def flow_approve(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = _run(ctx, d.id)
    _, _, f = engine.find_flow(ctx.db, ctx.workspace_id, r.project_id, r.flow_id)
    if ctx.dry_run:
        return ToolResult(engine.run_out(r), f"'{(r.waiting or {}).get('title', '')}' {(r.waiting or {}).get('count', 0)}건을 실행해요.")
    engine.approve(ctx.db, ctx.workspace_id, r, f)
    return ToolResult(engine.run_out(r), _say(r))


@tool("flow.reject", "자동화 거절", "Drop the waiting step of a flow run (nothing more runs).", IdIn, "reversible", STAFF, flow=False)
def flow_reject(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = _run(ctx, d.id)
    if r.status != "waiting":
        raise ToolError("승인을 기다리는 자동화가 아니에요.", code="not_waiting", status=409)
    title = (r.waiting or {}).get("title", "")
    r.steps = list(r.steps) + [{"step": "-", "tool": "-", "status": "rejected", "summary": f"'{title}' 거절"}]
    r.status = "rejected"
    r.waiting = None
    r.finished_at = engine.now_utc()
    return ToolResult(engine.run_out(r), f"{eul(repr_q(title))} 하지 않기로 했어요.")


class NoIn(BaseModel):
    pass


@tool("flow.recipes", "자동화 레시피", "Ready-made automations with their settings forms.", NoIn, "read", STAFF_ASSIST)
def flow_recipes(ctx: ToolContext, _: NoIn) -> ToolResult:
    return ToolResult({"recipes": recipes.catalog()})


class BuildIn(BaseModel):
    recipe: str
    params: Dict[str, Any] = {}
    flow_id: Optional[str] = Field(default=None, pattern=r"^[a-z][a-z0-9-]{0,39}$")


@tool("flow.recipe_build", "레시피로 자동화 만들기", "Turn a recipe + settings into a spec.flows entry (nothing is saved; "
      "add it with core.spec_patch).", BuildIn, "read", STAFF_ASSIST)
def flow_recipe_build(ctx: ToolContext, d: BuildIn) -> ToolResult:
    return ToolResult(recipes.build(d.recipe, d.params, d.flow_id))


flow = registry.register(Module(
    id="flow", version="1.0.0", title="자동화", description="이벤트·예약·수동으로 모듈 도구를 자동 실행 (spec.flows)", core=True,
    tools=[flow_run, flow_runs, flow_approve, flow_reject, flow_recipes, flow_recipe_build],
))
