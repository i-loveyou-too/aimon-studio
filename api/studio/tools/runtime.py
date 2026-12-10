"""Tool runtime: permission → input validation → (preview | execute) → post-condition → log → undo.

The same path serves the UI (via="ui"), the agent (via="agent") and flows (via="flow").

Approval rules
  read          never needs approval
  reversible    needs approval unless the caller is a person acting in the UI (the click is the approval)
  irreversible  always needs explicit approval (approved=True)
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional
from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy.orm import Session

from ..models import ToolRun, now_utc
from ..modules.registry import Tool, ToolContext, ToolError, ToolResult, registry


class NeedsApproval(ToolError):
    def __init__(self, tool: str):
        super().__init__(f"'{tool}'은(는) 승인이 필요해요.", code="needs_approval", status=409)


class Forbidden(ToolError):
    def __init__(self, tool: str, role: str):
        super().__init__(f"{role} 권한으로는 '{tool}'을(를) 쓸 수 없어요.", code="forbidden", status=403)


class VerifyFailed(ToolError):
    def __init__(self, tool: str, why: str):
        super().__init__(f"'{tool}' 실행 결과 확인에 실패해서 되돌렸어요: {why}", code="verify_failed", status=500)


def needs_approval(t: Tool, via: str) -> bool:
    if t.risk == "read":
        return False
    if t.risk == "irreversible":
        return True
    return via not in ("ui", "system")


@dataclass
class Call:
    tool: str
    input: Dict[str, Any] = field(default_factory=dict)


@dataclass
class Outcome:
    tool: str
    output: Dict[str, Any]
    summary: str
    run_id: Optional[UUID]
    undo: Optional[Dict[str, Any]]
    risk: str
    events: List[Dict[str, Any]] = field(default_factory=list)


def _check(t: Tool, ctx: ToolContext, raw: Dict[str, Any], *, module: bool = True):
    if ctx.role not in t.roles:
        raise Forbidden(t.name, ctx.role)
    if ctx.via == "flow" and not t.flow:
        raise ToolError(f"'{t.name}'은(는) 자동화에서 쓸 수 없어요.", code="not_flow_tool", status=403)
    mod = registry.modules.get(t.module)
    if module and mod is not None and not mod.core:
        from ..models import ModuleInstall
        from sqlalchemy import select

        on = ctx.db.execute(select(ModuleInstall.enabled).where(ModuleInstall.workspace_id == ctx.workspace_id,
                                                                ModuleInstall.module_id == t.module)).scalar()
        if not on:
            raise ToolError(f"'{mod.title}' 모듈이 꺼져 있어요. 먼저 켜 주세요.", code="module_off", status=409)
    try:
        return t.input.model_validate(raw or {})
    except ValidationError as e:
        raise ToolError(f"'{t.name}' 입력이 올바르지 않아요: {e.errors(include_url=False)}", code="bad_input", status=422)


def _run_one(t: Tool, ctx: ToolContext, data) -> ToolResult:
    res = t.run(ctx, data)
    ctx.db.flush()
    if t.verify is not None:
        why = t.verify(ctx, data, res)
        if why:
            raise VerifyFailed(t.name, why)
    return res


def preview(ctx: ToolContext, calls: List[Call]) -> List[Outcome]:
    """Run the calls inside a savepoint and roll everything back. Shows exactly what execute would do."""
    db: Session = ctx.db
    out: List[Outcome] = []
    ctx.dry_run = True
    mark = len(ctx.events)
    sp = db.begin_nested()
    try:
        for c in calls:
            t = registry.tool(c.tool)
            data = _check(t, ctx, c.input)
            n = len(ctx.events)
            res = _run_one(t, ctx, data)
            out.append(Outcome(t.name, res.output, res.summary, None, res.undo, t.risk, ctx.events[n:]))
    finally:
        sp.rollback()
        ctx.dry_run = False
        del ctx.events[mark:]
    return out


def execute(ctx: ToolContext, calls: List[Call], *, approved: bool = False, note: str = "") -> List[Outcome]:
    """Run all calls atomically: if any fails (or its check fails) none of them stay. Each call is logged."""
    db: Session = ctx.db
    tools = [registry.tool(c.tool) for c in calls]
    for t, c in zip(tools, calls):
        _check(t, ctx, c.input, module=False)  # a module may be turned on by an earlier call in the same batch
        if needs_approval(t, ctx.via) and not approved:
            raise NeedsApproval(t.name)

    out: List[Outcome] = []
    mark = len(ctx.events)
    prev_run = ctx.run_id  # a tool may call execute again (e.g. accepting a suggestion): keep the outer run id
    nested = getattr(ctx, "_executing", False)
    ctx._executing = True
    sp = db.begin_nested()
    try:
        for t, c in zip(tools, calls):
            data = _check(t, ctx, c.input)
            rid = uuid4()
            ctx.run_id = rid
            n = len(ctx.events)
            res = _run_one(t, ctx, data)
            if t.risk != "read":
                db.add(ToolRun(id=rid, workspace_id=ctx.workspace_id, actor_id=ctx.actor_id, via=ctx.via,
                               tool=t.name, input=data.model_dump(mode="json"), output=res.output, status="done",
                               undo=res.undo, note=note[:300]))
            out.append(Outcome(t.name, res.output, res.summary, rid if t.risk != "read" else None, res.undo, t.risk,
                               ctx.events[n:]))
        db.flush()
        sp.commit()
    except Exception as e:  # ToolError or unexpected: roll back everything, keep a failure record
        sp.rollback()
        del ctx.events[mark:]
        _log_failure(ctx, calls, e)
        raise
    finally:
        ctx.run_id = prev_run
        ctx._executing = nested
    evs = [e for o in out for e in o.events]
    if evs and not nested:  # only the outermost call hands events to automations (once each)
        from ..flow.engine import dispatch

        dispatch(ctx, evs)  # automations listening to these events (never raises)
    return out


def _log_failure(ctx: ToolContext, calls: List[Call], e: Exception) -> None:
    for c in calls:
        if c.tool in registry.tools and registry.tools[c.tool].risk != "read":
            ctx.db.add(ToolRun(workspace_id=ctx.workspace_id, actor_id=ctx.actor_id, via=ctx.via, tool=c.tool,
                               input=c.input or {}, status="failed", error=str(e)[:2000]))
    ctx.db.flush()


def undo(ctx: ToolContext, run_id: UUID) -> Outcome:
    """Undo one earlier run by executing its recorded undo call (itself logged, so it can be undone too)."""
    run = ctx.db.get(ToolRun, run_id)
    if run is None or run.workspace_id != ctx.workspace_id:
        raise ToolError("실행 기록을 찾을 수 없어요.", code="not_found", status=404)
    if run.status != "done":
        raise ToolError("이미 되돌렸거나 실패한 실행이에요.", code="not_undoable")
    if not run.undo:
        raise ToolError("이 실행은 되돌릴 수 없어요.", code="not_undoable")
    # undoing is the reverse of something already approved: the person asking for it is the approval
    [o] = execute(ctx, [Call(run.undo["tool"], run.undo.get("input") or {})], approved=True, note=f"undo {run.id}")
    run.status = "undone"
    run.undone_by = o.run_id
    ctx.db.flush()
    return o


def run_tool(ctx: ToolContext, name: str, raw: Dict[str, Any], *, approved: bool = False) -> Outcome:
    return execute(ctx, [Call(name, raw)], approved=approved)[0]


def now() -> Any:
    return now_utc()
