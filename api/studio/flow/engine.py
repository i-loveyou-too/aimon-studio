"""Runs spec.flows: event / schedule / manual triggers → steps through the tool runtime (via="flow").

- A flow runs with the channel owner's authority, but only tools marked flow=True, and every call is logged and undoable.
- Reversible steps run right away. An irreversible step (e.g. report.publish) parks the run as "waiting" until a teacher
  approves it (flow.approve) — automation never does something that can't be taken back on its own.
- Each step is its own atomic unit; a failing step stops the run and is recorded (earlier steps stay, each undoable).
- Events raised by a flow can start other flows, up to MAX_DEPTH, so loops end.
"""

from __future__ import annotations

import logging
from datetime import date, datetime
from typing import Any, Dict, List, Optional, Tuple
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models import FlowRun, Project, SpecVersion, Workspace, now_utc
from ..modules import records as R
from ..modules.registry import ToolContext, ToolError, registry
from . import cron
from .expr import ExprError, check, render, scope_for

KST = ZoneInfo("Asia/Seoul")
MAX_DEPTH = 3
log = logging.getLogger("studio.flow")


def today_kst() -> date:
    return datetime.now(KST).date()


def flows_of(db: Session, ws_id: UUID, project_id: Optional[UUID] = None) -> List[Tuple[Project, int, Dict[str, Any]]]:
    """Flows in the current revision of every live project (the teacher's switch is `enabled`)."""
    q = select(Project).where(Project.workspace_id == ws_id, Project.archived_at.is_(None))
    if project_id:
        q = q.where(Project.id == project_id)
    out = []
    for p in db.execute(q).scalars():
        v = db.execute(select(SpecVersion).where(SpecVersion.project_id == p.id, SpecVersion.rev == p.current_rev)).scalar_one()
        for f in (v.spec or {}).get("flows", []):
            out.append((p, p.current_rev, f))
    return out


def _flow_ctx(db: Session, ws_id: UUID, depth: int) -> ToolContext:
    owner = db.get(Workspace, ws_id).owner_id
    return ToolContext(db=db, workspace_id=ws_id, actor_id=owner, role="owner", via="flow", flow_depth=depth)


def _where_ok(where: Dict[str, Any], payload: Dict[str, Any]) -> bool:
    return all(str(payload.get(k)) == str(v) for k, v in (where or {}).items())


def dispatch(ctx: ToolContext, events: List[Dict[str, Any]]) -> List[FlowRun]:
    """Start every enabled event flow that listens to these events. Never raises into the caller."""
    if ctx.flow_depth >= MAX_DEPTH or ctx.dry_run:
        return []
    started = []
    try:
        flows = [x for x in flows_of(ctx.db, ctx.workspace_id)
                 if x[2].get("enabled") and x[2].get("trigger", {}).get("kind") == "event"]
    except Exception:  # pragma: no cover - never break the caller
        log.exception("flow lookup failed")
        return []
    _module_listeners(ctx, events)
    for ev in events:
        for p, rev, f in flows:
            tr = f["trigger"]
            if tr.get("event") != ev["event"] or not _where_ok(tr.get("where") or {}, ev.get("payload") or {}):
                continue
            r = start(ctx.db, ctx.workspace_id, p, rev, f, "event", event={"name": ev["event"], **(ev.get("payload") or {})},
                      depth=ctx.flow_depth + 1)
            if r is not None:
                started.append(r)
    return started


def _module_listeners(ctx: ToolContext, events: List[Dict[str, Any]]) -> None:
    hooks = [(m, ev) for ev in events for m in registry.modules.values() if ev["event"] in m.listeners]
    if not hooks:
        return
    on = set(_installed(ctx))
    for m, ev in hooks:
        if m.id not in on:
            continue
        fctx = _flow_ctx(ctx.db, ctx.workspace_id, ctx.flow_depth + 1)
        sp = ctx.db.begin_nested()
        try:
            m.listeners[ev["event"]](fctx, ev.get("payload") or {})
            sp.commit()
        except Exception:
            sp.rollback()
            log.exception("listener %s for %s failed", m.id, ev["event"])


def start(db: Session, ws_id: UUID, project: Project, rev: int, flow: Dict[str, Any], trigger: str, *,
          event: Optional[Dict[str, Any]] = None, started_by: Optional[UUID] = None, depth: int = 1,
          dedupe: Optional[str] = None, today: Optional[date] = None) -> Optional[FlowRun]:
    run = FlowRun(workspace_id=ws_id, project_id=project.id, flow_id=flow["id"], flow_name=flow.get("name", "")[:80], rev=rev,
                  trigger=trigger, event=event, status="running", steps=[], dedupe_key=dedupe, started_by=started_by)
    sp = db.begin_nested()
    try:
        db.add(run)
        db.flush()
        sp.commit()
    except IntegrityError:  # this schedule slot already ran
        sp.rollback()
        return None
    scope = scope_for(today or today_kst(), event)
    _advance(db, ws_id, run, flow.get("steps") or [], 0, scope, depth)
    return run


def _items(fctx: ToolContext, src: str, scope: Dict[str, Any]) -> List[Any]:
    if src == "students.active":
        if "students" not in {m for m in _installed(fctx)}:
            return []
        return [{"id": str(r.id), "name": r.data.get("name")} for r in R.listing(fctx, "students", "student", limit=5000)
                if r.data.get("status", "active") == "active"]
    v = render("{{" + src + "}}", scope)
    if v is None:
        return []
    if not isinstance(v, list):
        raise ExprError(f"for_each '{src}'는 목록이 아니에요")
    return [x if isinstance(x, dict) else {"value": x, "id": x} for x in v]


def _installed(ctx: ToolContext):
    from ..modules.core import installed_modules

    return installed_modules(ctx)


def _plain(scope: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in scope.items() if not k.startswith("_") and k != "item"}


def _advance(db: Session, ws_id: UUID, run: FlowRun, steps: List[Dict[str, Any]], idx: int, scope: Dict[str, Any],
             depth: int, approved_calls: Optional[List[Dict[str, Any]]] = None) -> None:
    from ..tools import runtime as rt

    fctx = _flow_ctx(db, ws_id, depth)
    log_steps = list(run.steps or [])
    scope.setdefault("steps", {})
    for i in range(idx, len(steps)):
        st = steps[i]
        try:
            t = registry.tool(st["tool"])
        except ToolError:
            return _finish(run, log_steps, "failed", f"없는 도구 {st['tool']}")
        if approved_calls is not None and i == idx:
            calls = approved_calls
        else:
            try:
                items = _items(fctx, st["for_each"], scope) if st.get("for_each") else [None]
                calls = []
                for it in items:
                    sc = {**scope, "item": it or {}}
                    if not check(st.get("when"), sc):
                        continue
                    calls.append(render(st.get("input") or {}, sc))
            except ExprError as e:
                return _finish(run, log_steps, "failed", f"{st['id']}: {e}")
            if not calls:
                log_steps.append({"step": st["id"], "tool": st["tool"], "status": "skipped",
                                  "summary": "조건에 맞지 않아 건너뜀" if st.get("when") else "대상이 없어 건너뜀"})
                continue
            if t.risk == "irreversible":
                run.steps = log_steps
                run.status = "waiting"
                run.waiting = {"index": i, "calls": calls, "scope": _plain(scope), "today": scope["today"], "depth": depth,
                               "title": t.title, "count": len(calls)}
                db.flush()
                return
        outs = []
        for c in calls:
            try:
                [o] = rt.execute(fctx, [rt.Call(st["tool"], c)], approved=True, note=f"자동화: {run.flow_name}")
            except ToolError as e:
                log_steps.append({"step": st["id"], "tool": st["tool"], "status": "failed", "input": c, "error": str(e)[:500]})
                return _finish(run, log_steps, "failed", None)
            outs.append(o.output)
            log_steps.append({"step": st["id"], "tool": st["tool"], "status": "done", "input": c, "summary": o.summary,
                              "run_id": str(o.run_id) if o.run_id else None})
        scope["steps"][st["id"]] = {"output": outs[-1] if outs else None, "outputs": outs}
    done = any(s["status"] == "done" for s in log_steps)
    _finish(run, log_steps, "done" if done else "skipped", None)


def _finish(run: FlowRun, steps: List[Dict[str, Any]], status: str, error: Optional[str]) -> None:
    if error:
        steps = steps + [{"step": "-", "tool": "-", "status": "failed", "error": error[:500]}]
    run.steps = steps
    run.status = status
    run.waiting = None
    run.finished_at = now_utc()


def approve(db: Session, ws_id: UUID, run: FlowRun, flow: Optional[Dict[str, Any]]) -> None:
    w = run.waiting or {}
    if run.status != "waiting" or not w:
        raise ToolError("승인을 기다리는 자동화가 아니에요.", code="not_waiting", status=409)
    steps = (flow or {}).get("steps")
    if steps is None:
        raise ToolError("이 자동화가 명세에서 지워졌어요. 거절해 주세요.", code="flow_gone", status=409)
    scope = {**scope_for(date.fromisoformat(w["today"]), (w.get("scope") or {}).get("event")), **(w.get("scope") or {})}
    scope["_today"] = date.fromisoformat(w["today"])
    run.status = "running"
    _advance(db, ws_id, run, steps, w["index"], scope, w.get("depth", 1), approved_calls=w["calls"])


def find_flow(db: Session, ws_id: UUID, project_id: UUID, flow_id: str) -> Tuple[Project, int, Optional[Dict[str, Any]]]:
    p = db.get(Project, project_id)
    if p is None or p.workspace_id != ws_id:
        raise ToolError("프로젝트를 찾을 수 없어요.", code="not_found", status=404)
    for pp, rev, f in flows_of(db, ws_id, project_id):
        if f["id"] == flow_id:
            return pp, rev, f
    return p, p.current_rev, None


def tick(db: Session, now: Optional[datetime] = None) -> List[FlowRun]:
    """Scheduler step: start every enabled schedule flow whose cron matches this minute (KST), once per minute slot."""
    from ..db import set_tenant

    t = (now or datetime.now(KST)).astimezone(KST)
    started: List[FlowRun] = []
    ws_ids = [w for (w,) in db.execute(select(Workspace.id).where(Workspace.kind == "channel")).all()]
    db.commit()
    for ws in ws_ids:
        set_tenant(db, ws)
        try:
            for p, rev, f in flows_of(db, ws):
                tr = f.get("trigger") or {}
                if not f.get("enabled") or tr.get("kind") != "schedule":
                    continue
                try:
                    if not cron.matches(tr["cron"], t):
                        continue
                except cron.CronError:
                    continue
                r = start(db, ws, p, rev, f, "schedule", dedupe=f"{f['id']}@{p.id.hex[:8]}@{t:%Y-%m-%dT%H:%M}", today=t.date())
                if r is not None:
                    started.append(r)
            db.commit()
        except Exception:
            log.exception("flow tick failed for workspace %s", ws)
            db.rollback()
    return started


def run_out(r: FlowRun) -> Dict[str, Any]:
    return {"id": str(r.id), "project_id": str(r.project_id), "flow_id": r.flow_id, "flow_name": r.flow_name, "rev": r.rev,
            "trigger": r.trigger, "event": r.event, "status": r.status, "steps": r.steps, "waiting": r.waiting,
            "created_at": r.created_at.isoformat() if r.created_at else None,
            "finished_at": r.finished_at.isoformat() if r.finished_at else None}
