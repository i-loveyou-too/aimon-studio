"""PLATFORM: templates (a system without its data, reusable by other channels), usage & plan, channel home.

A template is just a spec + the modules it needs. Starting from one installs the modules and creates a project with that
spec as rev 1 — through the same tools, in one atomic batch, undoable as one.
"""

from __future__ import annotations
from ..josa import eul, iga, euro, repr_q

import copy
import re
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..models import (FlowRun, Project, Record, SpecVersion, StoredFile, Template, ToolRun, Workspace, now_utc)
from .registry import ALL, STAFF, STAFF_ASSIST, Module, ToolContext, ToolError, ToolResult, registry, tool

KST = ZoneInfo("Asia/Seoul")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

# ---------------------------------------------------------------- plans (limits warn; billing comes later)

PLANS: Dict[str, Dict[str, Any]] = {
    "free": {"title": "무료", "students": 5, "storage_mb": 1024, "ai_runs": 300, "flow_runs": 300},
    "pro": {"title": "프로", "students": 50, "storage_mb": 20480, "ai_runs": 5000, "flow_runs": 10000},
    "academy": {"title": "학원", "students": 500, "storage_mb": 204800, "ai_runs": 50000, "flow_runs": 100000},
}


# ---------------------------------------------------------------- built-in templates

def _blk(i: str, t: str, **props) -> Dict[str, Any]:
    return {"id": i, "type": t, "props": props}


def _page(i: str, title: str, path: str, aud: str, *sections) -> Dict[str, Any]:
    return {"id": i, "title": title, "path": path, "audience": aud, "sections": list(sections)}


def _sec(i: str, layout: str, *blocks) -> Dict[str, Any]:
    return {"id": i, "layout": layout, "blocks": list(blocks)}


def _builtin_math() -> Dict[str, Any]:
    from ..flow import recipes

    weekly = recipes.build("weekly_report", {"weekday": 0, "hour": 21})["flow"]
    weekly["enabled"] = False  # the teacher turns it on
    patch = recipes.build("patch_on_wrong", {"min_wrong": 3})["flow"]
    mods = ["students", "calendar", "checklist", "memo", "timer", "bank", "paper", "grade", "solve", "fix", "report", "class", "coach"]
    spec = {
        "version": 1, "meta": {"title": "수학 관리반", "description": "숙제·학습지·자동 채점·오답 복습·리포트를 한 곳에서"},
        "theme": {"accent": "#d33b2c", "paper": "grid", "font": "sans"},
        "modules": {m: {"settings": {}} for m in mods},
        "pages": [
            _page("home", "강사 홈", "/", "teacher",
                  _sec("today", "two", _blk("t1", "coach.today", title="오늘 챙길 것"), _blk("t2", "coach.suggestions")),
                  _sec("class", "two", _blk("t3", "solve.recent"), _blk("t4", "calendar.agenda")),
                  _sec("people", "two", _blk("t5", "students.roster"), _blk("t6", "bank.stats"))),
            _page("student", "학생", "/student", "student",
                  _sec("s-today", "one", _blk("s1", "coach.today")),
                  _sec("s-work", "two", _blk("s2", "solve.todo"), _blk("s3", "fix.today")),
                  _sec("s-study", "two", _blk("s4", "timer.study"), _blk("s5", "checklist.today"))),
            _page("parent", "학부모", "/parent", "parent",
                  _sec("p1", "two", _blk("p-me", "students.me_card"), _blk("p-rep", "report.latest")),
                  _sec("p2", "two", _blk("p-todo", "solve.todo", title="과제"), _blk("p-week", "timer.week"))),
        ],
        "flows": [patch, weekly],
    }
    return {"key": "math-class", "name": "수학 관리반", "description": spec["meta"]["description"], "spec": spec, "modules": mods}


def _builtin_self() -> Dict[str, Any]:
    mods = ["students", "calendar", "checklist", "timer", "coach"]
    spec = {
        "version": 1, "meta": {"title": "자기주도 학습", "description": "오늘 할 일·공부 타이머·D-day로 스스로 관리"},
        "theme": {"accent": "#d33b2c", "paper": "lined", "font": "sans"},
        "modules": {m: {"settings": {}} for m in mods},
        "pages": [
            _page("home", "관리", "/", "teacher", _sec("main", "two", _blk("r", "students.roster"), _blk("a", "calendar.month"))),
            _page("me", "나의 하루", "/me", "student",
                  _sec("m1", "two", _blk("m-today", "coach.today"), _blk("m-dday", "calendar.dday")),
                  _sec("m2", "two", _blk("m-timer", "timer.study"), _blk("m-week", "timer.week")),
                  _sec("m3", "one", _blk("m-check", "checklist.today"))),
        ],
        "flows": [],
    }
    return {"key": "self-study", "name": "자기주도 학습", "description": spec["meta"]["description"], "spec": spec, "modules": mods}


def _builtin_aimon() -> Dict[str, Any]:
    """The existing AIMON screens as the starting point: the same components, placed as blocks."""
    mods = ["students", "class", "aimon"]
    spec = {
        "version": 1, "meta": {"title": "AIMON 기본", "description": "지금 쓰는 AIMON 화면 그대로: 학생 홈·과제·캘린더·성장 기록·모의고사·CLASS"},
        "theme": {"accent": "#d33b2c", "paper": "plain", "font": "sans"},
        "modules": {m: {"settings": {}} for m in mods},
        "pages": [
            _page("home", "선생님", "/", "teacher", _sec("t", "one", _blk("t-app", "aimon.teacher_app"))),
            _page("student", "학생 홈", "/student", "student",
                  _sec("s1", "one", _blk("s-focus", "aimon.home_focus")),
                  _sec("s2", "two", _blk("s-week", "aimon.week"), _blk("s-tasks", "aimon.tasks")),
                  _sec("s3", "one", _blk("s-boards", "aimon.class_boards", title="수업 자료실"))),
            _page("student-app", "학생 앱", "/student/app", "student", _sec("a", "one", _blk("a-app", "aimon.student_app"))),
        ],
        "flows": [],
    }
    return {"key": "aimon", "name": "AIMON 기본", "description": spec["meta"]["description"], "spec": spec, "modules": mods}


BUILTINS = {b["key"]: b for b in (_builtin_aimon(), _builtin_math(), _builtin_self())}


# ---------------------------------------------------------------- helpers


def strip_data(spec: Dict[str, Any]) -> tuple[Dict[str, Any], List[str]]:
    """Remove the channel's data references (ids of students, records, files) so the spec can travel."""
    s = copy.deepcopy(spec)
    notes: List[str] = []

    def scrub(v: Any) -> Any:
        if isinstance(v, str) and UUID_RE.match(v):
            return None
        if isinstance(v, dict):
            return {k: x for k, x in ((k, scrub(x)) for k, x in v.items()) if x is not None}
        if isinstance(v, list):
            return [x for x in (scrub(x) for x in v) if x is not None]
        return v

    for pg in s.get("pages", []):
        for sec in pg.get("sections", []):
            for b in sec.get("blocks", []):
                before = b.get("props") or {}
                b["props"] = scrub(before)
                if b["props"] != before:
                    notes.append(f"{pg['title']}/{b['type']}: 학생·파일 지정 값을 뺐어요")
    for f in s.get("flows", []):
        before = copy.deepcopy(f.get("steps", []))
        f["steps"] = scrub(f.get("steps", []))
        if f["steps"] != before:
            f["enabled"] = False
            notes.append(f"자동화 '{f['name']}': 특정 학생을 가리키던 값을 빼고 꺼 두었어요")
    return s, notes


def modules_of(spec: Dict[str, Any]) -> List[str]:
    """Spec modules + their dependencies, in install order."""
    out: List[str] = []

    def add(m: str) -> None:
        mod = registry.modules.get(m)
        if mod is None or mod.core or m in out:
            return
        for d in mod.depends_on:
            add(d)
        out.append(m)

    for m in spec.get("modules", {}):
        add(m)
    return out


# ---------------------------------------------------------------- tools


class SaveIn(BaseModel):
    project_id: UUID
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    visibility: Literal["private", "public"] = "private"


def tpl_out(t: Template, mine: bool) -> Dict[str, Any]:
    return {"id": str(t.id), "key": None, "name": t.name, "description": t.description, "visibility": t.visibility,
            "modules": t.modules, "mine": mine, "uses": t.uses, "builtin": False,
            "pages": [{"title": p["title"], "audience": p["audience"]} for p in t.spec.get("pages", [])],
            "flows": [f["name"] for f in t.spec.get("flows", [])]}


@tool("platform.template_save", "템플릿으로 저장", "Save a project's current spec (without the channel's data) as a template.",
      SaveIn, "reversible", STAFF, flow=False)
def template_save(ctx: ToolContext, d: SaveIn) -> ToolResult:
    p = ctx.db.get(Project, d.project_id)
    if p is None or p.workspace_id != ctx.workspace_id:
        raise ToolError("프로젝트를 찾을 수 없어요.", code="not_found", status=404)
    spec = ctx.db.execute(select(SpecVersion.spec).where(SpecVersion.project_id == p.id, SpecVersion.rev == p.current_rev)).scalar_one()
    clean, notes = strip_data(spec)
    from ..spec.validate import SpecInvalid, validate_spec

    try:
        clean = validate_spec(clean, set(registry.modules))
    except SpecInvalid as e:
        raise ToolError("템플릿으로 만들 수 없어요: " + "; ".join(e.problems[:5]), code="spec_invalid", status=422)
    t = Template(workspace_id=ctx.workspace_id, name=d.name, description=d.description, visibility=d.visibility, spec=clean,
                 modules=modules_of(clean), source_project_id=p.id, created_by=ctx.actor_id)
    ctx.db.add(t)
    ctx.db.flush()
    ctx.emit("platform.template_saved", id=str(t.id), visibility=d.visibility)
    return ToolResult({**tpl_out(t, True), "notes": notes}, f"'{d.name}' 템플릿으로 저장해요." + (f" ({len(notes)}곳 정리)" if notes else ""),
                      {"tool": "platform.template_delete", "input": {"id": str(t.id)}})


class IdIn(BaseModel):
    id: UUID


@tool("platform.template_delete", "템플릿 지우기", "Delete one of this channel's templates (restorable).", IdIn, "reversible", STAFF,
      flow=False)
def template_delete(ctx: ToolContext, d: IdIn) -> ToolResult:
    t = ctx.db.get(Template, d.id)
    if t is None or t.workspace_id != ctx.workspace_id or t.deleted_at is not None:
        raise ToolError("템플릿을 찾을 수 없어요.", code="not_found", status=404)
    t.deleted_at = now_utc()
    return ToolResult({"id": str(t.id)}, f"'{t.name}' 템플릿을 지워요.", {"tool": "platform.template_restore", "input": {"id": str(t.id)}})


@tool("platform.template_restore", "템플릿 되살리기", "Undo of template_delete.", IdIn, "reversible", STAFF, flow=False)
def template_restore(ctx: ToolContext, d: IdIn) -> ToolResult:
    t = ctx.db.get(Template, d.id)
    if t is None or t.workspace_id != ctx.workspace_id:
        raise ToolError("템플릿을 찾을 수 없어요.", code="not_found", status=404)
    t.deleted_at = None
    return ToolResult({"id": str(t.id)}, f"'{t.name}' 템플릿을 되살려요.", {"tool": "platform.template_delete", "input": {"id": str(t.id)}})


class VisIn(BaseModel):
    id: UUID
    visibility: Literal["private", "public"]


@tool("platform.template_share", "템플릿 공개 범위", "Make a template public (other channels can start from it) or private.",
      VisIn, "reversible", STAFF, flow=False)
def template_share(ctx: ToolContext, d: VisIn) -> ToolResult:
    t = ctx.db.get(Template, d.id)
    if t is None or t.workspace_id != ctx.workspace_id or t.deleted_at is not None:
        raise ToolError("템플릿을 찾을 수 없어요.", code="not_found", status=404)
    before = t.visibility
    t.visibility = d.visibility
    return ToolResult(tpl_out(t, True), "모두에게 공개해요." if d.visibility == "public" else "우리 채널에서만 써요.",
                      {"tool": "platform.template_share", "input": {"id": str(t.id), "visibility": before}})


class NoIn(BaseModel):
    pass


@tool("platform.template_list", "템플릿 목록", "Built-in templates, this channel's, and public ones from other channels.", NoIn,
      "read", STAFF_ASSIST)
def template_list(ctx: ToolContext, _: NoIn) -> ToolResult:
    out = [{"id": None, "key": b["key"], "name": b["name"], "description": b["description"], "visibility": "public",
            "modules": b["modules"], "mine": False, "uses": 0, "builtin": True,
            "pages": [{"title": p["title"], "audience": p["audience"]} for p in b["spec"]["pages"]],
            "flows": [f["name"] for f in b["spec"]["flows"]]} for b in BUILTINS.values()]
    rows = ctx.db.execute(select(Template).where(Template.deleted_at.is_(None)).order_by(Template.created_at.desc())).scalars()
    out += [tpl_out(t, t.workspace_id == ctx.workspace_id) for t in rows]  # RLS: own + public
    return ToolResult({"templates": out})


class StartIn(BaseModel):
    template_id: Optional[UUID] = None
    key: Optional[str] = None  # built-in
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")
    name: str = Field(min_length=1, max_length=80)


@tool("platform.project_from_template", "템플릿으로 시작", "Install the template's modules and create a project from it "
      "(one batch, undoable as one).", StartIn, "reversible", STAFF, flow=False)
def project_from_template(ctx: ToolContext, d: StartIn) -> ToolResult:
    from ..tools import runtime as rt
    from .core import installed_modules

    if d.key:
        b = BUILTINS.get(d.key)
        if b is None:
            raise ToolError("없는 템플릿이에요.", code="not_found", status=404)
        spec, mods, tname, t = copy.deepcopy(b["spec"]), b["modules"], b["name"], None
    elif d.template_id:
        t = ctx.db.get(Template, d.template_id)  # RLS shows own + public
        if t is None or t.deleted_at is not None:
            raise ToolError("템플릿을 찾을 수 없어요.", code="not_found", status=404)
        spec, mods, tname = copy.deepcopy(t.spec), modules_of(t.spec), t.name
    else:
        raise ToolError("template_id 또는 key가 필요해요.", code="bad_input", status=422)
    spec["meta"]["title"] = d.name[:80]
    have = set(installed_modules(ctx))
    calls = [rt.Call("core.module_install", {"module_id": m}) for m in mods if m not in have]
    calls.append(rt.Call("core.project_create", {"slug": d.slug, "name": d.name, "spec": spec}))
    outs = rt.execute(ctx, calls, approved=True, note=f"템플릿 '{tname}'으로 시작")
    if t is not None and t.workspace_id == ctx.workspace_id:
        t.uses += 1
    project = outs[-1].output
    ctx.emit("platform.project_started", project_id=project["id"], template=tname)
    runs = [str(o.run_id) for o in outs if o.run_id]
    installed = [c.input["module_id"] for c in calls[:-1]]
    return ToolResult({"project": project, "installed": installed, "runs": runs},
                      f"{euro(repr_q(tname))} {eul(repr_q(d.name))} 만들어요." + (f" 모듈 {len(installed)}개를 켜요." if installed else ""),
                      {"tool": "platform.undo_runs", "input": {"runs": runs}})


class RunsIn(BaseModel):
    runs: List[UUID] = Field(min_length=1, max_length=100)


@tool("platform.undo_runs", "여러 실행 되돌리기", "Undo several runs, newest first (undo of composite tools).", RunsIn,
      "reversible", STAFF, flow=False)
def undo_runs(ctx: ToolContext, d: RunsIn) -> ToolResult:
    from ..tools import runtime as rt

    done = []
    for rid in reversed(d.runs):
        done.append(str(rt.undo(ctx, rid).run_id))
    return ToolResult({"undone": [str(r) for r in d.runs]}, f"{len(d.runs)}개 실행을 되돌려요.",
                      {"tool": "platform.undo_runs", "input": {"runs": list(reversed(done))}})


@tool("platform.usage", "사용량", "This month's usage against the channel's plan: active students, AI and automation runs, storage.",
      NoIn, "read", STAFF)
def usage(ctx: ToolContext, _: NoIn) -> ToolResult:
    ws = ctx.db.get(Workspace, ctx.workspace_id)
    now = datetime.now(KST)
    month = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    runs = dict(ctx.db.execute(select(ToolRun.via, func.count()).where(ToolRun.workspace_id == ctx.workspace_id,
                                                                     ToolRun.created_at >= month).group_by(ToolRun.via)).all())
    flows = ctx.db.execute(select(func.count()).select_from(FlowRun).where(FlowRun.workspace_id == ctx.workspace_id,
                                                                          FlowRun.created_at >= month)).scalar()
    storage = ctx.db.execute(select(func.coalesce(func.sum(StoredFile.size), 0)).where(StoredFile.workspace_id == ctx.workspace_id,
                                                                                       StoredFile.deleted_at.is_(None))).scalar()
    # active student = a student profile (status active) with any record about them touched this month
    active_ids = {r.id for r in ctx.db.execute(select(Record).where(Record.workspace_id == ctx.workspace_id, Record.module_id == "students",
                                                                     Record.kind == "student", Record.deleted_at.is_(None))).scalars()
                  if r.data.get("status", "active") == "active"}
    touched = {sid for (sid,) in ctx.db.execute(select(Record.subject_id).where(Record.workspace_id == ctx.workspace_id,
                                                                                 Record.updated_at >= month,
                                                                                 Record.subject_id.is_not(None)).distinct()).all()}
    plan = PLANS.get(ws.plan, PLANS["free"])
    m = {"active_students": len(active_ids & touched), "students": len(active_ids), "ai_runs": runs.get("agent", 0),
         "flow_runs": int(flows or 0), "tool_runs": sum(runs.values()), "by_via": runs, "storage_mb": round(int(storage) / 1048576, 1)}
    over = [k for k, lim in (("active_students", plan["students"]), ("ai_runs", plan["ai_runs"]), ("flow_runs", plan["flow_runs"]),
                             ("storage_mb", plan["storage_mb"])) if m[k] > lim]
    return ToolResult({"plan": ws.plan, "plan_title": plan["title"], "limits": plan, "usage": m, "over": over,
                       "month": month.date().isoformat(), "plans": PLANS},
                      f"{plan['title']} 플랜 · 활성 학생 {m['active_students']}/{plan['students']}명" + (" · 한도 초과 있음" if over else ""))


platform = registry.register(Module(
    id="platform", version="1.0.0", title="플랫폼", description="템플릿(저장·공유·시작), 사용량·플랜", core=True,
    tools=[template_save, template_delete, template_restore, template_share, template_list, project_from_template, undo_runs, usage],
    events=["platform.template_saved", "platform.project_started"],
))
