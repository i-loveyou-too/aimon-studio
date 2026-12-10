"""BASIC modules: students, calendar, checklist, memo, timer.

Concepts carried over from AIMON 2.x (see LEGACY.md): student status (재원/휴원/퇴원) with a log,
lessons on the calendar with D-day, the teacher's private memo never shown to students.
"""

from __future__ import annotations
from ..josa import eul, iga, euro, repr_q

import datetime as dt
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, field_validator, model_validator

from ..models import Membership, Record, now_utc
from . import records as R
from .kit import STAFF_ROLES, IdIn, can_see, crud, events_for, my_student_ids, require, subject_check, validate
from .registry import ALL, STAFF, STAFF_ASSIST, BlockDef, Module, Tool, ToolContext, ToolError, ToolResult, registry, tool

KST = ZoneInfo("Asia/Seoul")
TEACH = frozenset({"teacher"})
STU = frozenset({"student"})


class NoProps(BaseModel):
    pass


def _aware(v: datetime) -> datetime:
    return v if v.tzinfo else v.replace(tzinfo=KST)


# ================================================================ students


class StudentData(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    grade: str = Field(default="", max_length=20)  # 학년: 고1, 중3 …
    school: str = Field(default="", max_length=60)
    status: Literal["active", "paused", "left"] = "active"
    account_id: Optional[str] = None  # linked student login (member of this workspace)
    parent_account_ids: List[str] = []
    phone: str = Field(default="", max_length=30)
    parent_phone: str = Field(default="", max_length=30)
    tags: List[str] = []
    note: str = Field(default="", max_length=2000)  # teacher-only
    status_log: List[Dict[str, Any]] = []


def _student_out(ctx: ToolContext, r: Record) -> Dict[str, Any]:
    o = R.out(r)
    if ctx.role not in STAFF_ROLES:  # private teacher fields never leave for students/parents
        for k in ("note", "parent_phone", "phone", "status_log", "parent_account_ids", "tags"):
            o.pop(k, None)
    return o


_st = crud("students", "student", "학생", StudentData, subject_field=None, write_roles=STAFF_ASSIST,
           read_roles=STAFF_ASSIST, sort_key=lambda x: (x.get("status") != "active", x.get("name", "")))


class StatusIn(BaseModel):
    id: UUID
    status: Literal["active", "paused", "left"]
    reason: str = Field(default="", max_length=200)


@tool("students.set_status", "학생 상태 바꾸기", "재원(active)/휴원(paused)/퇴원(left). Logged with reason.", StatusIn,
      "reversible", STAFF)
def students_set_status(ctx: ToolContext, d: StatusIn) -> ToolResult:
    r = R.get(ctx, "students", "student", d.id)
    old = r.data.get("status", "active")
    if old == d.status:
        raise ToolError("이미 그 상태예요.", code="no_change")
    log = list(r.data.get("status_log") or []) + [{"from": old, "to": d.status, "reason": d.reason,
                                                   "at": now_utc().isoformat(), "by": str(ctx.actor_id)}]
    before = R.update(ctx, r, {**r.data, "status": d.status, "status_log": log})
    ctx.emit("students.status_changed", id=str(r.id), before=old, after=d.status)
    label = {"active": "재원", "paused": "휴원", "left": "퇴원"}
    return ToolResult(R.out(r), f"{r.data['name']} 학생을 {label[d.status]}(으)로 바꿔요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


class LinkIn(BaseModel):
    id: UUID
    account_id: UUID
    as_: Literal["student", "parent"] = Field(default="student", alias="as")

    model_config = {"populate_by_name": True}


@tool("students.link_account", "학생 계정 연결", "Link a member account to a student profile as the student or a parent.",
      LinkIn, "reversible", STAFF, flow=False)
def students_link_account(ctx: ToolContext, d: LinkIn) -> ToolResult:
    from sqlalchemy import select

    r = R.get(ctx, "students", "student", d.id)
    m = ctx.db.execute(select(Membership).where(Membership.workspace_id == ctx.workspace_id,
                                                Membership.account_id == d.account_id)).scalar_one_or_none()
    if m is None or m.role != d.as_:
        raise ToolError(f"이 채널의 {('학생' if d.as_ == 'student' else '학부모')} 구성원이 아니에요.", code="bad_input", status=422)
    data = dict(r.data)
    acc = str(d.account_id)
    if d.as_ == "student":
        for other in R.listing(ctx, "students", "student"):
            if other.id != r.id and other.data.get("account_id") == acc:
                raise ToolError("이미 다른 학생 프로필에 연결된 계정이에요.", code="exists", status=409)
        data["account_id"] = acc
    else:
        data["parent_account_ids"] = sorted(set(data.get("parent_account_ids") or []) | {acc})
    before = R.update(ctx, r, data)
    return ToolResult(R.out(r), "계정을 연결해요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


@tool("students.me", "내 학생 정보", "The caller's own student profile (student/parent).", NoProps, "read", ALL)
def students_me(ctx: ToolContext, _: NoProps) -> ToolResult:
    ids = my_student_ids(ctx)
    rows = [ctx.db.get(Record, i) for i in ids]
    return ToolResult({"students": [_student_out(ctx, r) for r in rows if r is not None]})


class RosterProps(BaseModel):
    show: Literal["active", "all"] = "active"
    title: str = "학생"


class RosterIn(BaseModel):
    show: Literal["active", "all"] = "active"


@tool("students.roster", "학생 명단(블록)", "Data for the roster block.", RosterIn, "read", STAFF_ASSIST)
def students_roster(ctx: ToolContext, d: RosterIn) -> ToolResult:
    rows = R.listing(ctx, "students", "student")
    items = [_student_out(ctx, r) for r in rows if d.show == "all" or r.data.get("status") == "active"]
    items.sort(key=lambda x: x["name"])
    counts = {s: sum(1 for r in rows if r.data.get("status") == s) for s in ("active", "paused", "left")}
    return ToolResult({"items": items, "counts": counts})


students = registry.register(Module(
    id="students", version="1.0.0", title="학생 관리", description="학생 명단, 재원·휴원·퇴원, 계정·학부모 연결",
    tools=list(_st.values()) + [students_set_status, students_link_account, students_me, students_roster],
    blocks=[BlockDef("students.roster", "학생 명단", frozenset({"teacher"}), RosterProps, "students.roster"),
            BlockDef("students.me_card", "내 정보", frozenset({"student", "parent"}), NoProps, "students.me")],
    events=events_for("students", "student") + ["students.status_changed"],
))


# ================================================================ calendar


class EventData(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    kind: Literal["lesson", "exam", "deadline", "personal", "other"] = "other"
    starts_at: datetime
    ends_at: Optional[datetime] = None
    all_day: bool = False
    student_id: Optional[UUID] = None
    place: str = Field(default="", max_length=80)
    note: str = Field(default="", max_length=1000)

    @model_validator(mode="after")
    def _order(self) -> "EventData":
        self.starts_at = _aware(self.starts_at)
        if self.ends_at is not None:
            self.ends_at = _aware(self.ends_at)
            if self.ends_at < self.starts_at:
                raise ValueError("끝나는 시간이 시작보다 빨라요")
        return self


def _ev_key(x: Dict[str, Any]):
    return x.get("starts_at") or ""


_ev = crud("calendar", "event", "일정", EventData, student_may="own", sort_key=_ev_key)


class RangeIn(BaseModel):
    start: date
    days: int = Field(default=7, ge=1, le=62)
    student_id: Optional[UUID] = None


def events_between(ctx: ToolContext, start: datetime, end: datetime, student_id: Optional[UUID] = None) -> List[Dict[str, Any]]:
    out = []
    for r in R.listing(ctx, "calendar", "event", subject_id=student_id, limit=5000):
        if not can_see(ctx, r):
            continue
        s = datetime.fromisoformat(r.data["starts_at"])
        e = datetime.fromisoformat(r.data["ends_at"]) if r.data.get("ends_at") else s
        if s < end and e >= start:
            out.append(R.out(r))
    out.sort(key=_ev_key)
    return out


@tool("calendar.range", "기간 일정", "Events from `start` (KST date) for `days` days.", RangeIn, "read", ALL)
def calendar_range(ctx: ToolContext, d: RangeIn) -> ToolResult:
    start = datetime.combine(d.start, datetime.min.time(), KST)
    return ToolResult({"start": d.start.isoformat(), "days": d.days,
                       "items": events_between(ctx, start, start + timedelta(days=d.days), d.student_id)})


class MonthProps(BaseModel):
    title: str = "이번 달"


class AgendaProps(BaseModel):
    title: str = "다가오는 일정"
    days: int = Field(default=7, ge=1, le=31)


class DdayProps(BaseModel):
    title: str = Field(default="수능", max_length=30)
    date: dt.date = dt.date(2027, 11, 18)


class DdayIn(BaseModel):
    title: str = "수능"
    date: dt.date


@tool("calendar.dday", "D-day", "Days left until a date (KST).", DdayIn, "read", ALL)
def calendar_dday(ctx: ToolContext, d: DdayIn) -> ToolResult:
    today = datetime.now(KST).date()
    n = (d.date - today).days
    return ToolResult({"title": d.title, "date": d.date.isoformat(), "days_left": n,
                       "label": f"D-{n}" if n > 0 else ("D-DAY" if n == 0 else f"D+{-n}")})


class MoveIn(BaseModel):
    id: UUID
    starts_at: datetime
    keep_length: bool = True


@tool("calendar.event_move", "일정 옮기기", "Move an event to a new start time (keeps its length).", MoveIn, "reversible",
      STAFF_ASSIST | STU)
def calendar_event_move(ctx: ToolContext, d: MoveIn) -> ToolResult:
    r = R.get(ctx, "calendar", "event", d.id)
    from .kit import can_edit

    require(can_see(ctx, r) and can_edit(ctx, r, r.subject_id, student_may="own"), "일정")
    s0 = datetime.fromisoformat(r.data["starts_at"])
    new_s = _aware(d.starts_at)
    data = dict(r.data)
    data["starts_at"] = new_s.isoformat()
    if r.data.get("ends_at") and d.keep_length:
        data["ends_at"] = (new_s + (datetime.fromisoformat(r.data["ends_at"]) - s0)).isoformat()
    data = validate(EventData, data)
    before = R.update(ctx, r, data)
    ctx.emit("calendar.event_moved", id=str(r.id), before=r.data.get("starts_at"), after=data["starts_at"])
    k = new_s.astimezone(KST)
    return ToolResult(R.out(r), f"{eul(repr_q(r.data['title']))} {k.month}/{k.day} {k.hour:02d}:{k.minute:02d}로 옮겨요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


calendar = registry.register(Module(
    id="calendar", version="1.0.0", title="캘린더", description="수업·시험·마감·개인 일정, D-day",
    depends_on=["students"],
    tools=list(_ev.values()) + [calendar_range, calendar_dday, calendar_event_move],
    blocks=[BlockDef("calendar.month", "월간 달력", frozenset({"teacher", "student", "parent"}), MonthProps, "calendar.range"),
            BlockDef("calendar.agenda", "다가오는 일정", frozenset({"teacher", "student", "parent"}), AgendaProps, "calendar.range"),
            BlockDef("calendar.dday", "D-day", frozenset({"teacher", "student", "parent", "public"}), DdayProps, "calendar.dday")],
    events=events_for("calendar", "event") + ["calendar.event_moved"],
))


# ================================================================ checklist


class Item(BaseModel):
    id: str = Field(min_length=1, max_length=20)
    text: str = Field(min_length=1, max_length=200)
    done: bool = False
    done_at: Optional[str] = None


class ListData(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    student_id: Optional[UUID] = None
    due: Optional[date] = None
    items: List[Item] = []

    @field_validator("items")
    @classmethod
    def _uniq(cls, v: List[Item]) -> List[Item]:
        if len({i.id for i in v}) != len(v):
            raise ValueError("duplicate item id")
        return v


_cl = crud("checklist", "list", "체크리스트", ListData, student_may="own",
           sort_key=lambda x: (x.get("due") or "9999", x.get("title", "")))


class ItemAddIn(BaseModel):
    list_id: UUID
    text: str = Field(min_length=1, max_length=200)


class ItemIn(BaseModel):
    list_id: UUID
    item_id: str
    done: Optional[bool] = None  # toggle when omitted


def _list_for_change(ctx: ToolContext, lid: UUID, *, tick: bool) -> Record:
    from .kit import can_edit

    r = R.get(ctx, "checklist", "list", lid)
    require(can_see(ctx, r) and can_edit(ctx, r, r.subject_id, student_may="subject" if tick else "own"), "체크리스트")
    return r


@tool("checklist.item_add", "항목 추가", "Add an item to a checklist.", ItemAddIn, "reversible", STAFF_ASSIST | STU)
def checklist_item_add(ctx: ToolContext, d: ItemAddIn) -> ToolResult:
    r = _list_for_change(ctx, d.list_id, tick=False)
    items = list(r.data.get("items") or [])
    iid = f"i{len(items) + 1}"
    while any(i["id"] == iid for i in items):
        iid += "x"
    items.append({"id": iid, "text": d.text, "done": False, "done_at": None})
    before = R.update(ctx, r, validate(ListData, {**r.data, "items": items}))
    return ToolResult(R.out(r), f"'{d.text}' 항목을 추가해요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


@tool("checklist.item_check", "체크하기", "Tick (or untick) an item. Students may tick items on lists about them.", ItemIn,
      "reversible", STAFF_ASSIST | STU)
def checklist_item_check(ctx: ToolContext, d: ItemIn) -> ToolResult:
    r = _list_for_change(ctx, d.list_id, tick=True)
    items = [dict(i) for i in r.data.get("items") or []]
    hit = next((i for i in items if i["id"] == d.item_id), None)
    if hit is None:
        raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
    hit["done"] = (not hit["done"]) if d.done is None else d.done
    hit["done_at"] = now_utc().isoformat() if hit["done"] else None
    before = R.update(ctx, r, validate(ListData, {**r.data, "items": items}))
    if hit["done"]:
        ctx.emit("checklist.item_checked", list_id=str(r.id), item_id=hit["id"], subject_id=str(r.subject_id) if r.subject_id else None)
        if all(i["done"] for i in items):
            ctx.emit("checklist.list_completed", list_id=str(r.id), subject_id=str(r.subject_id) if r.subject_id else None)
    return ToolResult(R.out(r), ("✓ " if hit["done"] else "체크 해제: ") + hit["text"],
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


@tool("checklist.item_remove", "항목 빼기", "Remove an item.", ItemIn, "reversible", STAFF_ASSIST | STU)
def checklist_item_remove(ctx: ToolContext, d: ItemIn) -> ToolResult:
    r = _list_for_change(ctx, d.list_id, tick=False)
    items = [i for i in r.data.get("items") or [] if i["id"] != d.item_id]
    if len(items) == len(r.data.get("items") or []):
        raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
    before = R.update(ctx, r, validate(ListData, {**r.data, "items": items}))
    return ToolResult(R.out(r), "항목을 빼요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


class TodayProps(BaseModel):
    title: str = "오늘 할 일"
    hide_done: bool = False


class OpenIn(BaseModel):
    student_id: Optional[UUID] = None


@tool("checklist.open", "진행 중 체크리스트(블록)", "Checklists with progress, unfinished first.", OpenIn, "read", ALL)
def checklist_open(ctx: ToolContext, d: OpenIn) -> ToolResult:
    rows = [r for r in R.listing(ctx, "checklist", "list", subject_id=d.student_id) if can_see(ctx, r)]
    items = []
    for r in rows:
        o = R.out(r)
        its = o.get("items") or []
        o["done_count"] = sum(1 for i in its if i["done"])
        o["total"] = len(its)
        items.append(o)
    items.sort(key=lambda x: (x["total"] > 0 and x["done_count"] == x["total"], x.get("due") or "9999"))
    return ToolResult({"items": items})


checklist = registry.register(Module(
    id="checklist", version="1.0.0", title="체크리스트", description="할 일 목록, 학생 본인 체크",
    depends_on=["students"],
    tools=list(_cl.values()) + [checklist_item_add, checklist_item_check, checklist_item_remove, checklist_open],
    blocks=[BlockDef("checklist.today", "할 일", frozenset({"teacher", "student", "parent"}), TodayProps, "checklist.open")],
    events=events_for("checklist", "list") + ["checklist.item_checked", "checklist.list_completed"],
))


# ================================================================ memo


class MemoData(BaseModel):
    title: str = Field(default="", max_length=80)
    body: str = Field(min_length=1, max_length=10000)
    student_id: Optional[UUID] = None
    pinned: bool = False
    share_with_student: bool = False  # teacher memo about a student: hidden unless shared


def _memo_visible(ctx: ToolContext, r: Record) -> bool:
    if ctx.role in STAFF_ROLES:
        return True
    if r.created_by == ctx.actor_id:
        return True
    return ctx.role == "student" and can_see(ctx, r) and bool(r.data.get("share_with_student"))


_mm = crud("memo", "memo", "메모", MemoData, student_may="own")


class BoardIn(BaseModel):
    student_id: Optional[UUID] = None
    limit: int = Field(default=20, ge=1, le=200)


@tool("memo.board", "메모판(블록)", "Pinned first, newest next. Teacher memos stay private unless shared.", BoardIn, "read", ALL)
def memo_board(ctx: ToolContext, d: BoardIn) -> ToolResult:
    rows = [r for r in R.listing(ctx, "memo", "memo", subject_id=d.student_id, limit=2000) if _memo_visible(ctx, r)]
    rows.sort(key=lambda r: (not r.data.get("pinned"), -r.updated_at.timestamp()))
    return ToolResult({"items": [R.out(r) for r in rows[: d.limit]]})


# a student must not read a teacher's private memo even through the generic list/get tools
_orig_list, _orig_get = _mm["list"].run, _mm["get"].run


def _memo_list(ctx: ToolContext, d) -> ToolResult:
    res = _orig_list(ctx, d)
    if ctx.role not in STAFF_ROLES:
        res.output["items"] = [i for i in res.output["items"] if _memo_visible(ctx, ctx.db.get(Record, UUID(i["id"])))]
    return res


def _memo_get(ctx: ToolContext, d) -> ToolResult:
    r = R.get(ctx, "memo", "memo", d.id)
    require(_memo_visible(ctx, r), "메모")
    return _orig_get(ctx, d)


_mm["list"].run, _mm["get"].run = _memo_list, _memo_get


class MemoProps(BaseModel):
    title: str = "메모"
    limit: int = Field(default=10, ge=1, le=50)


memo = registry.register(Module(
    id="memo", version="1.0.0", title="메모", description="강사 비공개 메모, 학생 공유 메모, 개인 메모",
    depends_on=["students"],
    tools=list(_mm.values()) + [memo_board],
    blocks=[BlockDef("memo.board", "메모판", frozenset({"teacher", "student"}), MemoProps, "memo.board")],
    events=events_for("memo", "memo"),
))


# ================================================================ timer


class TimerSettings(BaseModel):
    daily_goal_minutes: int = Field(default=120, ge=0, le=1440)
    max_session_hours: int = Field(default=6, ge=1, le=24)  # a forgotten timer stops counting here


class StartIn(BaseModel):
    label: str = Field(default="공부", max_length=40)


class StopIn(BaseModel):
    id: Optional[UUID] = None  # default: my running session


def _running(ctx: ToolContext) -> List[Record]:
    return [r for r in R.listing(ctx, "timer", "session", limit=5000)
            if r.created_by == ctx.actor_id and not r.data.get("ended_at")]


def _settings(ctx: ToolContext) -> TimerSettings:
    from .core import installed_modules

    row = installed_modules(ctx).get("timer")
    return TimerSettings.model_validate(row.settings if row else {})


@tool("timer.start", "타이머 시작", "Start a study session for the caller (one at a time).", StartIn, "reversible", ALL - {"parent"})
def timer_start(ctx: ToolContext, d: StartIn) -> ToolResult:
    if _running(ctx):
        raise ToolError("이미 타이머가 돌아가고 있어요.", code="exists", status=409)
    mine = my_student_ids(ctx)
    r = R.create(ctx, "timer", "session", {"label": d.label, "started_at": now_utc().isoformat(), "ended_at": None, "seconds": 0},
                 subject_id=mine[0] if mine else None)
    ctx.emit("timer.started", id=str(r.id))
    return ToolResult(R.out(r), f"'{d.label}' 타이머를 시작해요.", {"tool": "timer.session_discard", "input": {"id": str(r.id)}})


@tool("timer.stop", "타이머 멈추기", "Stop the caller's running session and record its length.", StopIn, "reversible", ALL - {"parent"})
def timer_stop(ctx: ToolContext, d: StopIn) -> ToolResult:
    run = _running(ctx)
    r = next((x for x in run if d.id is None or x.id == d.id), None)
    if r is None:
        raise ToolError("돌아가는 타이머가 없어요.", code="not_found", status=404)
    start = datetime.fromisoformat(r.data["started_at"])
    end = now_utc()
    cap = timedelta(hours=_settings(ctx).max_session_hours)
    secs = int(min(end - start, cap).total_seconds())
    before = R.update(ctx, r, {**r.data, "ended_at": end.isoformat(), "seconds": secs})
    ctx.emit("timer.stopped", id=str(r.id), seconds=secs, subject_id=str(r.subject_id) if r.subject_id else None)
    return ToolResult(R.out(r), f"{secs // 60}분 기록했어요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


@tool("timer.session_discard", "기록 버리기", "Delete a timer session (restorable).", IdIn, "reversible", ALL - {"parent"})
def timer_session_discard(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = R.get(ctx, "timer", "session", d.id)
    require(r.created_by == ctx.actor_id or ctx.role in STAFF, "타이머 기록")
    before = R.delete(ctx, r)
    return ToolResult({"id": str(r.id)}, "타이머 기록을 버려요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


class SummaryIn(BaseModel):
    days: int = Field(default=7, ge=1, le=62)
    student_id: Optional[UUID] = None


@tool("timer.summary", "공부 시간 요약", "Minutes per KST day for the caller (or a student, for staff/parents).", SummaryIn, "read", ALL)
def timer_summary(ctx: ToolContext, d: SummaryIn) -> ToolResult:
    today = datetime.now(KST).date()
    first = today - timedelta(days=d.days - 1)
    per: Dict[str, int] = {(first + timedelta(days=i)).isoformat(): 0 for i in range(d.days)}
    running = None
    for r in R.listing(ctx, "timer", "session", subject_id=d.student_id, limit=10000):
        if d.student_id is None and r.created_by != ctx.actor_id:
            continue
        if not can_see(ctx, r):
            continue
        if not r.data.get("ended_at"):
            if r.created_by == ctx.actor_id:
                running = R.out(r)
            continue
        day = datetime.fromisoformat(r.data["started_at"]).astimezone(KST).date().isoformat()
        if day in per:
            per[day] += r.data.get("seconds", 0)
    goal = _settings(ctx).daily_goal_minutes
    return ToolResult({"goal_minutes": goal, "running": running,
                       "days": [{"date": k, "minutes": v // 60} for k, v in per.items()],
                       "today_minutes": per[today.isoformat()] // 60})


class TimerProps(BaseModel):
    title: str = "공부 타이머"


timer = registry.register(Module(
    id="timer", version="1.0.0", title="타이머", description="공부 시간 측정, 일일 목표",
    depends_on=["students"], settings=TimerSettings,
    tools=[timer_start, timer_stop, timer_session_discard, timer_summary],
    blocks=[BlockDef("timer.study", "공부 타이머", frozenset({"student", "teacher"}), TimerProps, "timer.summary"),
            BlockDef("timer.week", "이번 주 공부 시간", frozenset({"teacher", "student", "parent"}), TimerProps, "timer.summary")],
    events=["timer.started", "timer.stopped"],
))
