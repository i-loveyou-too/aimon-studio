"""PERSONAL AI: the teacher's assistant and the student's coach. Same runtime, same tools, different role.

- Memory: settings = the spec; facts = read tools at the moment of asking; context = coach notes (with expiry).
- coach.today: "오늘 뭐 해?" / "오늘 챙길 것" — a prioritized list built from real records; every item carries the real tool
  call (or page) that does it. Students/parents only see their own; staff see the class.
- Suggestions: situations noticed from events (wrong answers piling up, homework overdue, no recent report) become
  suggestion cards. Accepting runs the suggested tool calls (logged, undoable as one); the third accept of the same kind
  offers to turn it into an automation (a FLOW recipe in the project spec).
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field

from ..models import Project, Record, SpecVersion
from . import records as R
from .kit import STAFF_ROLES, can_see, crud, events_for, my_student_ids, require, validate
from .registry import ALL, STAFF, STAFF_ASSIST, BlockDef, Module, ToolContext, ToolError, ToolResult, registry, tool

KST = ZoneInfo("Asia/Seoul")


def _today() -> date:
    return datetime.now(KST).date()


def _on(ctx: ToolContext) -> set:
    from .core import installed_modules

    return set(installed_modules(ctx))


# ---------------------------------------------------------------- memory: context notes


class NoteData(BaseModel):
    body: str = Field(min_length=1, max_length=2000)
    student_id: Optional[UUID] = None
    expires: Optional[date] = None  # context memory fades: e.g. "this week: exam prep mode"


_notes = crud("coach", "note", "기억 메모", NoteData, student_may="own", write_roles=STAFF_ASSIST | {"student"})


def active_notes(ctx: ToolContext, student_id: Optional[UUID] = None) -> List[Dict[str, Any]]:
    today = _today().isoformat()
    out = []
    for r in R.listing(ctx, "coach", "note", limit=2000):
        if not can_see(ctx, r) or (r.data.get("expires") and r.data["expires"] < today):
            continue
        if student_id and r.subject_id not in (None, student_id):
            continue
        out.append(R.out(r))
    return out


# ---------------------------------------------------------------- today


class TodayIn(BaseModel):
    student_id: Optional[UUID] = None


def _item(kind: str, title: str, why: str = "", *, rank: int, action: Optional[Dict[str, Any]] = None,
          link: Optional[str] = None, student: Optional[str] = None) -> Dict[str, Any]:
    return {"kind": kind, "title": title, "why": why, "rank": rank, "action": action, "link": link, "student": student}


def _student_today(ctx: ToolContext, sid: UUID, on: set, today: date) -> List[Dict[str, Any]]:
    t = today.isoformat()
    items: List[Dict[str, Any]] = []
    if "solve" in on:
        for r in R.listing(ctx, "solve", "assignment", subject_id=sid, limit=2000):
            if r.data.get("status") != "assigned":
                continue
            due = r.data.get("due")
            if due and due < t:
                items.append(_item("assignment", r.data.get("title", "학습지"), f"마감 {due[5:].replace('-', '/')} 지남", rank=0,
                                   link=f"solve/{r.id}"))
            elif due and due <= (today + timedelta(days=1)).isoformat():
                items.append(_item("assignment", r.data.get("title", "학습지"), "오늘 마감" if due == t else "내일 마감", rank=1,
                                   link=f"solve/{r.id}"))
            else:
                items.append(_item("assignment", r.data.get("title", "학습지"), f"마감 {due[5:].replace('-', '/')}" if due else "",
                                   rank=4, link=f"solve/{r.id}"))
    if "calendar" in on:
        start = datetime.combine(today, datetime.min.time(), KST)
        for r in R.listing(ctx, "calendar", "event", subject_id=sid, limit=5000):
            at = datetime.fromisoformat(r.data["starts_at"])
            if start <= at < start + timedelta(days=1):
                k = r.data.get("kind")
                items.append(_item("event", r.data["title"], f"{at.astimezone(KST):%H:%M}" + (" 수업" if k == "lesson" else " 시험" if k == "exam" else ""),
                                   rank=1 if k in ("lesson", "exam") else 3))
    if "fix" in on:
        due = [r for r in R.listing(ctx, "fix", "review", subject_id=sid, limit=20000)
               if r.data.get("status") == "due" and r.data["due"] <= t]
        if due:
            items.append(_item("review", f"오답 복습 {len(due)}문항", "어제까지 틀렸던 문제 다시 풀기", rank=2, link="#fix"))
    if "checklist" in on:
        for r in R.listing(ctx, "checklist", "list", subject_id=sid, limit=2000):
            left = [i for i in r.data.get("items", []) if not i.get("done")]
            due = r.data.get("due")
            if left and (not due or due <= (today + timedelta(days=2)).isoformat()):
                items.append(_item("checklist", f"{r.data.get('title', '할 일')} {len(left)}개 남음", left[0]["text"],
                                   rank=2 if due and due <= t else 3, link="#checklist"))
    if "timer" in on and ctx.role == "student":
        from .basic import SummaryIn, timer_summary

        s = timer_summary.run(ctx, SummaryIn(days=1)).output
        goal, mins = s.get("goal_minutes") or 0, s.get("today_minutes") or 0
        if goal and mins < goal and not s.get("running"):
            items.append(_item("study", f"공부 {goal - mins}분 더", f"오늘 {mins}/{goal}분", rank=3,
                               action={"tool": "timer.start", "input": {}}))
    return items


def _staff_today(ctx: ToolContext, on: set, today: date) -> List[Dict[str, Any]]:
    t = today.isoformat()
    names = {r.id: r.data.get("name", "") for r in R.listing(ctx, "students", "student", limit=5000)} if "students" in on else {}
    active = {r.id for r in R.listing(ctx, "students", "student", limit=5000) if r.data.get("status", "active") == "active"} if names else set()
    items: List[Dict[str, Any]] = []
    if "solve" in on:
        waiting = [r for r in R.listing(ctx, "solve", "assignment", limit=10000) if r.data.get("status") == "submitted"]
        for r in waiting[:20]:
            items.append(_item("grade", f"{names.get(r.subject_id, '')} '{r.data.get('title')}' 직접 채점",
                               f"{len((r.data.get('result') or {}).get('pending') or [])}문항 대기", rank=0, link=f"solve/{r.id}",
                               student=names.get(r.subject_id)))
        late: Dict[UUID, int] = {}
        for r in R.listing(ctx, "solve", "assignment", limit=10000):
            if r.data.get("status") == "assigned" and r.data.get("due") and r.data["due"] < t:
                late[r.subject_id] = late.get(r.subject_id, 0) + 1
        for sid, n in late.items():
            items.append(_item("late", f"{names.get(sid, '')} 미제출 {n}개", "마감 지난 학습지", rank=1, student=names.get(sid)))
    if "calendar" in on:
        start = datetime.combine(today, datetime.min.time(), KST)
        for r in R.listing(ctx, "calendar", "event", limit=10000):
            at = datetime.fromisoformat(r.data["starts_at"])
            if start <= at < start + timedelta(days=1) and r.data.get("kind") in ("lesson", "exam"):
                items.append(_item("event", r.data["title"], f"{at.astimezone(KST):%H:%M}", rank=2,
                                   student=names.get(r.subject_id) if r.subject_id else None))
    if "fix" in on:
        piles: Dict[UUID, int] = {}
        for r in R.listing(ctx, "fix", "review", limit=50000):
            if r.data.get("status") == "due" and r.data["due"] <= t:
                piles[r.subject_id] = piles.get(r.subject_id, 0) + 1
        for sid, n in sorted(piles.items(), key=lambda x: -x[1]):
            if n >= 3:
                items.append(_item("review", f"{names.get(sid, '')} 밀린 복습 {n}문항", "PATCH 학습지로 묶어 내줄 수 있어요", rank=2,
                                   action={"tool": "fix.make_paper", "input": {"student_id": str(sid), "until": t}},
                                   student=names.get(sid)))
    if "report" in on and active:
        cutoff = (today - timedelta(days=14)).isoformat()
        recent = {r.subject_id for r in R.listing(ctx, "report", "report", limit=10000) if r.data.get("end", "") >= cutoff}
        missing = [sid for sid in active if sid not in recent]
        if missing:
            items.append(_item("report", f"2주 넘게 리포트 없는 학생 {len(missing)}명",
                               ", ".join(sorted(names[s] for s in missing)[:6]), rank=3, link="edu#report"))
    if "coach" in on:
        n = sum(1 for r in R.listing(ctx, "coach", "suggestion", limit=2000) if r.data.get("status") == "open")
        if n:
            items.append(_item("suggestion", f"AI 제안 {n}개", "아래 제안 카드에서 확인", rank=1, link="#suggestions"))
    return items


def _say(items: List[Dict[str, Any]], who: str) -> str:
    if not items:
        return f"{who}오늘은 급한 일이 없어요."
    head = " · ".join(f"{'①②③④⑤'[i]} {x['title']}" + (f"({x['why']})" if x["why"] and i < 3 else "") for i, x in enumerate(items[:5]))
    more = f" 외 {len(items) - 5}개" if len(items) > 5 else ""
    return f"{who}오늘 {len(items)}개: {head}{more}"


@tool("coach.today", "오늘 할 일", "Student/parent: today's plan from real records (overdue first). Staff: what needs attention.",
      TodayIn, "read", ALL)
def coach_today(ctx: ToolContext, d: TodayIn) -> ToolResult:
    on, today = _on(ctx), _today()
    if ctx.role in STAFF_ROLES and d.student_id is None:
        items = _staff_today(ctx, on, today)
        who, sid = "", None
    else:
        mine = my_student_ids(ctx) if ctx.role not in STAFF_ROLES else [d.student_id]
        sid = d.student_id if d.student_id in mine else (mine[0] if mine else None)
        if sid is None:
            return ToolResult({"items": [], "notes": [], "role": ctx.role}, "연결된 학생 정보가 없어요.")
        items = _student_today(ctx, sid, on, today)
        who = ""
    items.sort(key=lambda x: x["rank"])
    notes = active_notes(ctx, sid) if "coach" in on else []
    return ToolResult({"items": items, "notes": notes, "role": ctx.role, "student_id": str(sid) if sid else None,
                       "date": today.isoformat()}, _say(items, who))


# ---------------------------------------------------------------- suggestions


class SuggestionData(BaseModel):
    kind: Literal["wrong_pile", "late", "no_report", "promote"]
    key: str = Field(max_length=120)  # one open card per situation
    student_id: Optional[UUID] = None
    title: str = Field(max_length=120)
    why: str = Field(default="", max_length=300)
    plan: List[Dict[str, Any]] = []  # [{"tool", "input"}] run on accept
    recipe: Optional[Dict[str, Any]] = None  # promote: {"recipe", "params"}
    status: Literal["open", "accepted", "dismissed"] = "open"
    runs: List[str] = []


class CoachSettings(BaseModel):
    wrong_pile: int = Field(default=5, ge=2, le=50, description="밀린 복습이 이만큼이면 PATCH 제안")
    late: int = Field(default=2, ge=1, le=20, description="미제출이 이만큼이면 확인 제안")
    report_days: int = Field(default=14, ge=3, le=60, description="리포트가 이 기간 없으면 제안")
    promote_after: int = Field(default=3, ge=2, le=10, description="같은 제안을 이만큼 승인하면 자동화 제안")


def _settings(ctx: ToolContext) -> CoachSettings:
    from .core import installed_modules

    row = installed_modules(ctx).get("coach")
    return CoachSettings.model_validate(row.settings if row else {})


def _open_keys(ctx: ToolContext) -> set:
    since = (_today() - timedelta(days=7)).isoformat()
    return {r.data["key"] for r in R.listing(ctx, "coach", "suggestion", limit=5000)
            if r.data.get("status") == "open" or (r.updated_at and r.updated_at.date().isoformat() >= since)}


def _suggest(ctx: ToolContext, data: Dict[str, Any], keys: set) -> Optional[Record]:
    if data["key"] in keys:
        return None
    keys.add(data["key"])
    sid = data.get("student_id")
    r = R.create(ctx, "coach", "suggestion", validate(SuggestionData, data), subject_id=UUID(sid) if sid else None)
    ctx.emit("coach.suggested", id=str(r.id), kind=data["kind"], subject_id=sid)
    return r


def scan(ctx: ToolContext, student_id: Optional[UUID] = None) -> List[Record]:
    on, today, cfg = _on(ctx), _today(), _settings(ctx)
    t = today.isoformat()
    keys = _open_keys(ctx)
    made: List[Record] = []
    names = {r.id: r.data.get("name", "") for r in R.listing(ctx, "students", "student", limit=5000)
             if r.data.get("status", "active") == "active"}
    targets = [student_id] if student_id else list(names)
    for sid in targets:
        if sid not in names:
            continue
        nm = names[sid]
        if "fix" in on:
            n = sum(1 for r in R.listing(ctx, "fix", "review", subject_id=sid, limit=20000)
                    if r.data.get("status") == "due" and r.data["due"] <= (today + timedelta(days=1)).isoformat())
            if n >= cfg.wrong_pile:
                r = _suggest(ctx, {"kind": "wrong_pile", "key": f"wrong_pile:{sid}", "student_id": str(sid),
                                   "title": f"{nm} 오답 {n}문항을 PATCH 학습지로 내줄까요?", "why": f"복습할 문항이 {n}개 쌓였어요.",
                                   "plan": [{"tool": "fix.make_paper", "input": {"student_id": str(sid), "until": (today + timedelta(days=1)).isoformat()}}]}, keys)
                made += [r] if r else []
        if "solve" in on:
            late = [r for r in R.listing(ctx, "solve", "assignment", subject_id=sid, limit=5000)
                    if r.data.get("status") == "assigned" and r.data.get("due") and r.data["due"] < t]
            if len(late) >= cfg.late and "memo" in on:
                r = _suggest(ctx, {"kind": "late", "key": f"late:{sid}:{len(late)}", "student_id": str(sid),
                                   "title": f"{nm} 미제출 {len(late)}개 — 상담 메모를 남길까요?",
                                   "why": ", ".join(x.data.get("title", "") for x in late[:3]),
                                   "plan": [{"tool": "memo.memo_create", "input": {"student_id": str(sid), "pinned": True,
                                                                                    "body": f"미제출 {len(late)}개 확인하기 ({t})"}}]}, keys)
                made += [r] if r else []
        if "report" in on:
            cutoff = (today - timedelta(days=cfg.report_days)).isoformat()
            if not any(r.data.get("end", "") >= cutoff for r in R.listing(ctx, "report", "report", subject_id=sid, limit=2000)):
                start = (today - timedelta(days=cfg.report_days - 1)).isoformat()
                r = _suggest(ctx, {"kind": "no_report", "key": f"no_report:{sid}:{t[:7]}", "student_id": str(sid),
                                   "title": f"{nm} 최근 {cfg.report_days}일 리포트를 만들까요?",
                                   "why": f"{cfg.report_days}일 넘게 리포트가 없어요.",
                                   "plan": [{"tool": "report.build", "input": {"student_id": str(sid), "start": start, "end": t}}]}, keys)
                made += [r] if r else []
    return made


class ScanIn(BaseModel):
    student_id: Optional[UUID] = None


@tool("coach.suggest_scan", "AI가 살펴보기", "Look at the class and open suggestion cards for situations that need a hand.",
      ScanIn, "reversible", STAFF_ASSIST)
def coach_scan(ctx: ToolContext, d: ScanIn) -> ToolResult:
    made = scan(ctx, d.student_id)
    undo = {"tool": "coach.suggestion_dismiss_many", "input": {"ids": [str(r.id) for r in made]}} if made else None
    return ToolResult({"made": [R.out(r) for r in made]}, f"새 제안 {len(made)}개" if made else "새로 제안할 일이 없어요.", undo)


class NoIn(BaseModel):
    pass


@tool("coach.suggestions", "AI 제안", "Open suggestion cards (newest first).", NoIn, "read", STAFF_ASSIST)
def coach_suggestions(ctx: ToolContext, _: NoIn) -> ToolResult:
    rows = [r for r in R.listing(ctx, "coach", "suggestion", limit=2000) if r.data.get("status") == "open"]
    rows.sort(key=lambda r: r.created_at, reverse=True)
    return ToolResult({"items": [R.out(r) for r in rows]})


class IdIn(BaseModel):
    id: UUID


class IdsIn(BaseModel):
    ids: List[UUID] = Field(min_length=1, max_length=200)


def _sugg(ctx: ToolContext, sid: UUID) -> Record:
    r = R.get(ctx, "coach", "suggestion", sid)
    require(ctx.role in STAFF_ROLES, "제안")
    return r


def _first_project(ctx: ToolContext) -> Optional[Project]:
    from sqlalchemy import select

    return ctx.db.execute(select(Project).where(Project.workspace_id == ctx.workspace_id, Project.archived_at.is_(None))
                          .order_by(Project.created_at)).scalars().first()


PROMOTE = {"wrong_pile": ("patch_on_wrong", {"min_wrong": 3}, "채점 때 오답이 3개 이상이면 PATCH 복습지를 자동으로 내줄까요?"),
           "no_report": ("weekly_report", {"weekday": 0, "hour": 21}, "매주 일요일 21시에 리포트를 자동으로 만들까요?")}


def _promote_plan(ctx: ToolContext, recipe: Dict[str, Any]) -> List[Dict[str, Any]]:
    from ..flow import recipes

    p = _first_project(ctx)
    if p is None:
        raise ToolError("자동화를 넣을 프로젝트가 없어요. 먼저 프로젝트를 만들어 주세요.", code="no_project", status=409)
    from sqlalchemy import select

    spec = ctx.db.execute(select(SpecVersion.spec).where(SpecVersion.project_id == p.id, SpecVersion.rev == p.current_rev)).scalar_one()
    ids = {f["id"] for f in spec.get("flows", [])}
    fid, n = recipe["recipe"].replace("_", "-"), 2
    while fid in ids:
        fid, n = f"{recipe['recipe'].replace('_', '-')}-{n}", n + 1
    b = recipes.build(recipe["recipe"], recipe.get("params") or {}, fid)
    calls = [{"tool": "core.module_install", "input": {"module_id": m}} for m in b["modules"] if m not in _on(ctx)]
    ops = [{"op": "add", "path": f"/modules/{m}", "value": {"settings": {}}} for m in b["modules"] if m not in spec.get("modules", {})]
    ops.append({"op": "add", "path": "/flows/-", "value": b["flow"]})
    calls.append({"tool": "core.spec_patch", "input": {"project_id": str(p.id), "base_rev": p.current_rev, "ops": ops,
                                                       "message": f"AI 제안: 자동화 '{b['flow']['name']}'"}})
    return calls


@tool("coach.suggestion_accept", "제안 받아들이기", "Run the suggestion's tool calls (one atomic batch, undoable together).",
      IdIn, "reversible", STAFF, flow=False)
def coach_accept(ctx: ToolContext, d: IdIn) -> ToolResult:
    from ..tools import runtime as rt

    r = _sugg(ctx, d.id)
    if r.data.get("status") != "open":
        raise ToolError("이미 처리한 제안이에요.", code="done", status=409)
    plan = _promote_plan(ctx, r.data["recipe"]) if r.data["kind"] == "promote" else r.data.get("plan") or []
    outs = rt.execute(ctx, [rt.Call(c["tool"], c.get("input") or {}) for c in plan], approved=True,
                      note=f"AI 제안: {r.data['title']}") if plan else []
    runs = [str(o.run_id) for o in outs if o.run_id]
    before = R.update(ctx, r, {**r.data, "status": "accepted", "runs": runs})
    ctx.emit("coach.accepted", id=str(r.id), kind=r.data["kind"])
    # third time the same kind is accepted → offer to automate it
    kind = r.data["kind"]
    promo = None
    if kind in PROMOTE:
        n = sum(1 for x in R.listing(ctx, "coach", "suggestion", limit=5000) if x.data.get("kind") == kind and x.data.get("status") == "accepted")
        if n >= _settings(ctx).promote_after:
            recipe, params, title = PROMOTE[kind]
            promo = _suggest(ctx, {"kind": "promote", "key": f"promote:{kind}", "title": title,
                                   "why": f"같은 제안을 {n}번 받아들였어요. 앞으로는 알아서 하도록 자동화를 켤까요?",
                                   "recipe": {"recipe": recipe, "params": params}}, _open_keys(ctx))
    summary = " · ".join(o.summary for o in outs) or "제안을 받아들였어요."
    return ToolResult({"suggestion": R.out(r), "runs": runs, "results": [o.output for o in outs],
                       "promote": R.out(promo) if promo else None}, summary,
                      {"tool": "coach.suggestion_unaccept", "input": {"id": str(r.id), "version": before, "runs": runs,
                                                                     "promote_id": str(promo.id) if promo else None}})


class UnacceptIn(BaseModel):
    id: UUID
    version: int
    runs: List[UUID] = []
    promote_id: Optional[UUID] = None


@tool("coach.suggestion_unaccept", "제안 되돌리기", "Undo of coach.suggestion_accept: undo its runs (newest first) and reopen the card.",
      UnacceptIn, "reversible", STAFF, flow=False)
def coach_unaccept(ctx: ToolContext, d: UnacceptIn) -> ToolResult:
    from ..tools import runtime as rt

    for rid in reversed(d.runs):
        rt.undo(ctx, rid)
    if d.promote_id:
        p = R.get(ctx, "coach", "suggestion", d.promote_id)
        if p.data.get("status") == "open":
            R.delete(ctx, p)
    r = _sugg(ctx, d.id)
    R.restore(ctx, r.id, d.version)
    return ToolResult({"id": str(r.id)}, "제안을 되돌렸어요.")


@tool("coach.suggestion_dismiss", "제안 넘기기", "Dismiss a suggestion card (it won't come back for a week).", IdIn,
      "reversible", STAFF_ASSIST)
def coach_dismiss(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = _sugg(ctx, d.id)
    before = R.update(ctx, r, {**r.data, "status": "dismissed"})
    return ToolResult({"id": str(r.id)}, "제안을 넘겼어요.", {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


@tool("coach.suggestion_dismiss_many", "제안 여러 개 넘기기", "Dismiss several suggestion cards.", IdsIn, "reversible", STAFF_ASSIST,
      flow=False)
def coach_dismiss_many(ctx: ToolContext, d: IdsIn) -> ToolResult:
    items = []
    for i in d.ids:
        r = _sugg(ctx, i)
        items.append({"record_id": str(r.id), "version": R.update(ctx, r, {**r.data, "status": "dismissed"})})
    return ToolResult({"count": len(items)}, f"제안 {len(items)}개를 넘겼어요.", {"tool": "core.record_restore_many", "input": {"items": items}})


def _on_graded(ctx: ToolContext, payload: Dict[str, Any]) -> None:
    sid = payload.get("subject_id")
    if sid:
        scan(ctx, UUID(sid))


class TodayProps(BaseModel):
    title: str = "오늘"


class SuggestProps(BaseModel):
    title: str = "AI 제안"


coach = registry.register(Module(
    id="coach", version="1.0.0", title="AI 코치·비서",
    description="학생에게는 '오늘 뭐 하지?', 강사에게는 '오늘 챙길 것'과 제안 카드. 기억 메모(만료 있음).",
    depends_on=["students"], settings=CoachSettings,
    tools=list(_notes.values()) + [coach_today, coach_scan, coach_suggestions, coach_accept, coach_unaccept, coach_dismiss,
                                   coach_dismiss_many],
    blocks=[BlockDef("coach.today", "오늘", frozenset({"student", "parent", "teacher"}), TodayProps, "coach.today"),
            BlockDef("coach.suggestions", "AI 제안", frozenset({"teacher"}), SuggestProps, "coach.suggestions")],
    events=events_for("coach", "note") + ["coach.suggested", "coach.accepted"],
    listeners={"grade.graded": _on_graded, "fix.reviewed": _on_graded},
))
