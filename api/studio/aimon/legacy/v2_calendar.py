"""AIMON 2.0 — 수업 캘린더 (/v2/admin/calendar...).

Built on the 1.0 schedule tables so both versions show the same calendar:

- 고정 수업 = ``student_lesson_schedules`` rule (요일·시간, 시작일~종료일). Its dates are computed at
  read time; a date only gets a ``student_lesson_events`` row once something happens to it.
- 변동 수업·보강 = a ``student_lesson_events`` row with no rule.
- 이번 수업만 변경/취소 = an override row for that date (1.0's own convention: status rescheduled or
  cancelled), plus a new row for the moved lesson pointing back with ``original_event_id``.
- 이후 전체 변경 = the old rule ends the day before and a new rule starts. Nothing is deleted.

Opening a lesson links it to a 2.0 수업 기록 (``math_v2_lessons``) so 리포트, 과제, PDF all hang off
the calendar. Every action is written to ``math_v2_lesson_changes``.
"""

from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta
from typing import Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel
from ..orm import Session

from .database import get_db
from .models import Student, StudentLessonEvent, StudentLessonSchedule
from .models_calendar import AssignmentMaterial, LessonChange, LessonEventLink
from .models_v2 import Assignment, Exam, Lesson, LessonFeedback
from .v2 import KST, MAX_FILE_BYTES, AssignmentOut, assignment_out, aware, get_assignment_or_404, get_student_or_404, now_utc, ui_status

router = APIRouter(prefix="/v2", tags=["v2-calendar"])

WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"]
TYPE_LABEL = {"regular": "정규", "extra": "추가", "makeup": "보강", "trial": "체험", "other": "기타"}
STATUS_LABEL = {"scheduled": "예정", "completed": "완료", "cancelled": "취소", "rescheduled": "변경됨"}
MAX_RANGE_DAYS = 62


# ---------------------------------------------------------------- time helpers


def hm(v: str) -> str:
    try:
        t = datetime.strptime(v.strip(), "%H:%M")
    except (ValueError, AttributeError):
        raise HTTPException(status_code=422, detail="시간은 18:30처럼 적어 주세요.")
    return t.strftime("%H:%M")


def mins(v: str) -> int:
    h, m = v.split(":")
    return int(h) * 60 + int(m)


def check_times(start: str, end: str) -> Tuple[str, str]:
    s, e = hm(start), hm(end)
    if mins(e) <= mins(s):
        raise HTTPException(status_code=422, detail="끝나는 시간이 시작 시간보다 뒤여야 해요.")
    return s, e


def at_kst(d: date, v: str) -> datetime:
    h, m = v.split(":")
    return datetime.combine(d, time(int(h), int(m)), tzinfo=KST)


def utc_at(d: date, v: str) -> datetime:
    from datetime import timezone

    return at_kst(d, v).astimezone(timezone.utc)


def bound(d: date) -> datetime:
    """Start of a KST day, in UTC (how 2.0 stores times)."""
    from datetime import timezone

    return at_kst(d, "00:00").astimezone(timezone.utc)


def kst_hm(dt: datetime) -> str:
    return aware(dt).astimezone(KST).strftime("%H:%M")


def kst_day(dt: datetime) -> date:
    return aware(dt).astimezone(KST).date()


# ---------------------------------------------------------------- occurrences


class Occ(BaseModel):
    """One lesson on the calendar, whether it has a row yet or not."""

    key: str  # e12 | s3-2026-11-24 | l40
    source: Literal["event", "schedule", "lesson"]
    student_id: int
    date: date
    start: str
    end: str
    status: str
    event_type: str
    title: Optional[str]
    location: Optional[str]
    memo: Optional[str]
    schedule_id: Optional[int]
    event_id: Optional[int]
    original_event_id: Optional[int]
    lesson_id: Optional[int] = None


def overlaps(a: Tuple[str, str], b: Tuple[str, str]) -> bool:
    return mins(a[0]) < mins(b[1]) and mins(b[0]) < mins(a[1])


def expand(db: Session, start: date, end: date, student_ids: Optional[List[int]] = None) -> List[Occ]:
    """Every lesson between start and end (inclusive), 1.0 rules + events + unlinked 2.0 lessons."""
    eq = db.query(StudentLessonEvent).filter(StudentLessonEvent.event_date >= start, StudentLessonEvent.event_date <= end)
    sq = db.query(StudentLessonSchedule).filter(StudentLessonSchedule.is_active.is_(True))
    if student_ids:
        eq = eq.filter(StudentLessonEvent.student_id.in_(student_ids))
        sq = sq.filter(StudentLessonSchedule.student_id.in_(student_ids))
    events = eq.all()
    out: List[Occ] = []
    overridden = set()
    for e in events:
        if e.schedule_id:  # 1.0 rule (lessons.synthesize_events): any row for a rule date replaces it
            overridden.add((e.schedule_id, e.event_date))
        out.append(
            Occ(key=f"e{e.id}", source="event", student_id=e.student_id, date=e.event_date, start=e.start_time, end=e.end_time,
                status=e.status, event_type=e.event_type, title=e.title, location=e.location, memo=e.memo,
                schedule_id=e.schedule_id, event_id=e.id, original_event_id=e.original_event_id)
        )
    for s in sq.all():
        first = max(start, s.effective_start_date)
        last = min(end, s.effective_end_date) if s.effective_end_date else end
        d = first + timedelta(days=(s.weekday - first.weekday()) % 7)
        while d <= last:
            if (s.id, d) not in overridden:
                out.append(
                    Occ(key=f"s{s.id}-{d.isoformat()}", source="schedule", student_id=s.student_id, date=d, start=s.start_time,
                        end=s.end_time, status="scheduled", event_type="regular", title=s.title, location=s.location, memo=None,
                        schedule_id=s.id, event_id=None, original_event_id=None)
                )
            d += timedelta(days=7)

    # 2.0 수업 기록: linked ones ride on their event; unlinked ones match a lesson at the same time or show on their own.
    lq = db.query(Lesson).filter(Lesson.starts_at >= bound(start), Lesson.starts_at < bound(end + timedelta(days=1)))
    if student_ids:
        lq = lq.filter(Lesson.student_id.in_(student_ids))
    lessons = lq.all()
    links = {l.lesson_id: l.event_id for l in db.query(LessonEventLink).filter(LessonEventLink.lesson_id.in_([x.id for x in lessons] or [0])).all()}
    by_event = {o.event_id: o for o in out if o.event_id}
    free = {}
    for o in out:
        if o.status not in ("cancelled", "rescheduled"):
            free.setdefault((o.student_id, o.date, o.start), o)
    for l in lessons:
        ev = links.get(l.id)
        if ev and ev in by_event:
            by_event[ev].lesson_id = l.id
            continue
        if ev:
            continue  # linked to an event outside this range or to a cancelled lesson shown elsewhere
        k = (l.student_id, kst_day(l.starts_at), kst_hm(l.starts_at))
        if k in free and free[k].lesson_id is None:
            free[k].lesson_id = l.id
            continue
        out.append(
            Occ(key=f"l{l.id}", source="lesson", student_id=l.student_id, date=kst_day(l.starts_at), start=kst_hm(l.starts_at),
                end=kst_hm(l.ends_at), status="scheduled", event_type="other", title=l.title, location=None, memo=None,
                schedule_id=None, event_id=None, original_event_id=None, lesson_id=l.id)
        )
    out.sort(key=lambda o: (o.date, o.start, o.student_id))
    return out


def live(o: Occ) -> bool:
    return o.status not in ("cancelled", "rescheduled")


def clashes(db: Session, d: date, start: str, end: str, skip: Tuple[str, ...] = ()) -> List[Occ]:
    return [o for o in expand(db, d, d) if live(o) and o.key not in skip and overlaps((o.start, o.end), (start, end))]


def clash_error(db: Session, found: List[Occ]) -> HTTPException:
    names = dict(db.query(Student.id, Student.name).filter(Student.id.in_({o.student_id for o in found})).all())
    rows = [{"student_id": o.student_id, "student_name": names.get(o.student_id, ""), "date": o.date.isoformat(), "start": o.start, "end": o.end} for o in found[:6]]
    first = rows[0]
    return HTTPException(
        status_code=409,
        detail={
            "message": f"{first['date']} {first['start']}–{first['end']}에 {first['student_name']} 수업이 있어요. 그래도 넣을까요?",
            "code": "overlap",
            "conflicts": rows,
        },
    )


# ---------------------------------------------------------------- output


class CalItem(BaseModel):
    key: str
    kind: Literal["lesson", "due", "exam"]
    student_id: int
    student_name: str
    date: date
    start: Optional[str]
    end: Optional[str]
    title: str
    # lesson
    source: Optional[str] = None
    status: Optional[str] = None
    status_label: Optional[str] = None
    event_type: Optional[str] = None
    type_label: Optional[str] = None
    location: Optional[str] = None
    memo: Optional[str] = None
    schedule_id: Optional[int] = None
    event_id: Optional[int] = None
    original_event_id: Optional[int] = None
    lesson_id: Optional[int] = None
    report: Optional[str] = None  # none | draft | published
    homework: int = 0
    conflict: bool = False
    fixed: bool = False
    # due / exam
    assignment_id: Optional[int] = None
    assignment_status: Optional[str] = None
    series: Optional[str] = None
    exam_id: Optional[int] = None


class CalendarOut(BaseModel):
    start: date
    end: date
    today: date
    items: List[CalItem]


def build_items(db: Session, start: date, end: date, student_id: Optional[int]) -> List[CalItem]:
    ids = [student_id] if student_id else None
    occs = expand(db, start, end, ids)
    names = dict(db.query(Student.id, Student.name).all())
    lesson_ids = [o.lesson_id for o in occs if o.lesson_id]
    fb = {f.lesson_id: f for f in db.query(LessonFeedback).filter(LessonFeedback.lesson_id.in_(lesson_ids or [0])).all()}
    hw: Dict[int, int] = {}
    for a in db.query(Assignment.lesson_id).filter(Assignment.lesson_id.in_(lesson_ids or [0])).all():
        hw[a[0]] = hw.get(a[0], 0) + 1
    clash_keys = set()
    by_day: Dict[date, List[Occ]] = {}
    for o in occs:
        if live(o):
            by_day.setdefault(o.date, []).append(o)
    # Conflicts are checked against every student's lessons, not only the filtered one.
    if student_id:
        for d, rows in list(by_day.items()):
            others = [o for o in expand(db, d, d) if live(o)]
            for o in rows:
                if any(x.key != o.key and overlaps((o.start, o.end), (x.start, x.end)) for x in others):
                    clash_keys.add(o.key)
    else:
        for rows in by_day.values():
            for i, a in enumerate(rows):
                for b in rows[i + 1 :]:
                    if overlaps((a.start, a.end), (b.start, b.end)):
                        clash_keys.update({a.key, b.key})
    items: List[CalItem] = []
    for o in occs:
        f = fb.get(o.lesson_id) if o.lesson_id else None
        report = None
        if o.lesson_id:
            report = "none" if f is None else ("published" if f.is_published else "draft")
        items.append(
            CalItem(
                key=o.key, kind="lesson", student_id=o.student_id, student_name=names.get(o.student_id, ""), date=o.date, start=o.start,
                end=o.end, title=o.title or "수업", source=o.source, status=o.status, status_label=STATUS_LABEL.get(o.status, o.status),
                event_type=o.event_type, type_label=TYPE_LABEL.get(o.event_type, o.event_type), location=o.location, memo=o.memo,
                schedule_id=o.schedule_id, event_id=o.event_id, original_event_id=o.original_event_id, lesson_id=o.lesson_id,
                report=report, homework=hw.get(o.lesson_id, 0) if o.lesson_id else 0, conflict=o.key in clash_keys,
                fixed=o.schedule_id is not None,
            )
        )
    now = now_utc()
    aq = db.query(Assignment).filter(Assignment.due_at >= bound(start), Assignment.due_at < bound(end + timedelta(days=1)))
    if student_id:
        aq = aq.filter(Assignment.student_id == student_id)
    for a in aq.all():
        fp = getattr(a, "fixpatch", None)
        items.append(
            CalItem(key=f"a{a.id}", kind="due", student_id=a.student_id, student_name=names.get(a.student_id, ""), date=kst_day(a.due_at),
                    start=kst_hm(a.due_at), end=None, title=a.title, assignment_id=a.id, assignment_status=ui_status(a, now),
                    series=getattr(fp, "series", None) if fp else None)
        )
    xq = db.query(Exam).filter(Exam.date >= start, Exam.date <= end)
    if student_id:
        xq = xq.filter(Exam.student_id == student_id)
    for x in xq.all():
        items.append(CalItem(key=f"x{x.id}", kind="exam", student_id=x.student_id, student_name=names.get(x.student_id, ""), date=x.date,
                             start=None, end=None, title=x.title, exam_id=x.id))
    items.sort(key=lambda i: (i.date, i.start or "99:99", {"lesson": 0, "due": 1, "exam": 2}[i.kind]))
    return items


@router.get("/admin/calendar", response_model=CalendarOut)
def admin_calendar(start: date, end: date, student_id: Optional[int] = None, db: Session = Depends(get_db)):
    if end < start or (end - start).days > MAX_RANGE_DAYS:
        raise HTTPException(status_code=422, detail="기간은 62일까지 볼 수 있어요.")
    return CalendarOut(start=start, end=end, today=datetime.now(KST).date(), items=build_items(db, start, end, student_id))


# ---------------------------------------------------------------- 고정 수업 목록


class ScheduleOut(BaseModel):
    id: int
    student_id: int
    title: Optional[str]
    weekday: int
    weekday_label: str
    start_time: str
    end_time: str
    effective_start_date: date
    effective_end_date: Optional[date]
    location: Optional[str]
    is_active: bool
    current: bool


def schedule_out(s: StudentLessonSchedule, today: date) -> ScheduleOut:
    return ScheduleOut(
        id=s.id, student_id=s.student_id, title=s.title, weekday=s.weekday, weekday_label=WEEKDAYS[s.weekday], start_time=s.start_time,
        end_time=s.end_time, effective_start_date=s.effective_start_date, effective_end_date=s.effective_end_date, location=s.location,
        is_active=s.is_active, current=bool(s.is_active and (s.effective_end_date is None or s.effective_end_date >= today)),
    )


@router.get("/admin/calendar/schedules", response_model=List[ScheduleOut])
def admin_schedules(student_id: int, db: Session = Depends(get_db)):
    today = datetime.now(KST).date()
    rows = db.query(StudentLessonSchedule).filter(StudentLessonSchedule.student_id == student_id).order_by(StudentLessonSchedule.effective_start_date.desc(), StudentLessonSchedule.id.desc()).all()
    return [schedule_out(s, today) for s in rows]


class ChangeOut(BaseModel):
    id: int
    action: str
    scope: str
    before: Optional[dict]
    after: Optional[dict]
    reason: Optional[str]
    created_at: datetime


@router.get("/admin/calendar/history", response_model=List[ChangeOut])
def admin_history(student_id: int, limit: int = Query(50, ge=1, le=300), db: Session = Depends(get_db)):
    rows = db.query(LessonChange).filter(LessonChange.student_id == student_id).order_by(LessonChange.id.desc()).limit(limit).all()
    load = lambda v: json.loads(v) if v else None  # noqa: E731
    return [ChangeOut(id=r.id, action=r.action, scope=r.scope, before=load(r.before), after=load(r.after), reason=r.reason, created_at=aware(r.created_at)) for r in rows]


def log(db: Session, student_id: int, action: str, scope: str = "one", schedule_id=None, event_id=None, before=None, after=None, reason=None) -> None:
    db.add(LessonChange(student_id=student_id, action=action, scope=scope, schedule_id=schedule_id, event_id=event_id,
                        before=json.dumps(before, ensure_ascii=False, default=str) if before else None,
                        after=json.dumps(after, ensure_ascii=False, default=str) if after else None,
                        reason=(reason or "").strip()[:300] or None))


def snap(e) -> dict:
    return {"date": e.event_date.isoformat(), "start": e.start_time, "end": e.end_time, "status": e.status, "type": e.event_type}


# ---------------------------------------------------------------- create


class LessonCreate(BaseModel):
    student_id: int
    mode: Literal["fixed", "once", "makeup"]
    date: date  # 고정: 첫 수업 날짜 (요일도 이 날짜로), 변동·보강: 그 날짜
    start_time: str
    end_time: str
    title: Optional[str] = None
    location: Optional[str] = None
    memo: Optional[str] = None
    until: Optional[date] = None  # 고정 수업 종료일 (없으면 계속)
    event_type: Literal["extra", "trial", "other"] = "extra"  # 변동 수업 종류
    makeup_for: Optional[str] = None  # 보강: 취소된 수업의 key (e12 또는 s3-2026-11-24)
    allow_overlap: bool = False


class Created(BaseModel):
    item_key: str
    schedule: Optional[ScheduleOut] = None


@router.post("/admin/calendar/lessons", response_model=Created, status_code=201)
def admin_create_lesson(payload: LessonCreate, db: Session = Depends(get_db)):
    get_student_or_404(db, payload.student_id)
    start, end = check_times(payload.start_time, payload.end_time)
    title = (payload.title or "").strip()[:200] or None
    location = (payload.location or "").strip()[:200] or None
    if payload.mode == "fixed":
        if payload.until and payload.until < payload.date:
            raise HTTPException(status_code=422, detail="종료일이 시작일보다 앞이에요.")
        wd = payload.date.weekday()
        for s in db.query(StudentLessonSchedule).filter(StudentLessonSchedule.student_id == payload.student_id, StudentLessonSchedule.is_active.is_(True),
                                                        StudentLessonSchedule.weekday == wd).all():
            ranges_meet = (s.effective_end_date is None or s.effective_end_date >= payload.date) and (payload.until is None or s.effective_start_date <= payload.until)
            if ranges_meet and overlaps((s.start_time, s.end_time), (start, end)):
                raise HTTPException(status_code=409, detail={"message": f"이미 매주 {WEEKDAYS[wd]} {s.start_time}–{s.end_time} 고정 수업이 있어요. 같은 반복 일정을 두 번 만들지 않았어요.", "code": "duplicate"})
        if not payload.allow_overlap:
            found = []
            for k in range(8):  # the next 8 weeks are enough to warn about a clash
                d = payload.date + timedelta(days=7 * k)
                if payload.until and d > payload.until:
                    break
                found += clashes(db, d, start, end)
            if found:
                raise clash_error(db, found)
        s = StudentLessonSchedule(student_id=payload.student_id, title=title, weekday=wd, start_time=start, end_time=end, timezone="Asia/Seoul",
                                  effective_start_date=payload.date, effective_end_date=payload.until, location=location,
                                  memo=(payload.memo or "").strip()[:500] or None, is_active=True)
        db.add(s)
        db.flush()
        log(db, payload.student_id, "create", "following", schedule_id=s.id, after={"weekday": WEEKDAYS[wd], "start": start, "end": end, "from": payload.date, "until": payload.until})
        db.commit()
        return Created(item_key=f"s{s.id}-{payload.date.isoformat()}", schedule=schedule_out(s, datetime.now(KST).date()))

    original = None
    if payload.mode == "makeup" and payload.makeup_for:
        original = materialize(db, payload.makeup_for)
        if original.student_id != payload.student_id:
            raise HTTPException(status_code=422, detail="다른 학생 수업의 보강으로 넣을 수 없어요.")
    if not payload.allow_overlap:
        found = clashes(db, payload.date, start, end)
        if found:
            raise clash_error(db, found)
    e = StudentLessonEvent(student_id=payload.student_id, schedule_id=None, event_date=payload.date, start_time=start, end_time=end, timezone="Asia/Seoul",
                           event_type="makeup" if payload.mode == "makeup" else payload.event_type, status="scheduled", title=title,
                           location=location, memo=(payload.memo or "").strip()[:500] or None,
                           original_event_id=original.id if original else None)
    db.add(e)
    db.flush()
    log(db, payload.student_id, "makeup" if payload.mode == "makeup" else "create", event_id=e.id, after=snap(e),
        before=snap(original) if original else None)
    db.commit()
    return Created(item_key=f"e{e.id}")


# ---------------------------------------------------------------- one lesson


def parse_key(key: str) -> Tuple[str, int, Optional[date]]:
    try:
        if key.startswith("e") or key.startswith("l"):
            return key[0], int(key[1:]), None
        if key.startswith("s"):
            sid, d = key[1:].split("-", 1)
            return "s", int(sid), date.fromisoformat(d)
    except ValueError:
        pass
    raise HTTPException(status_code=422, detail="수업을 찾을 수 없어요.")


def materialize(db: Session, key: str) -> StudentLessonEvent:
    """The event row for a calendar item, making the override row for a 고정 수업 date if needed."""
    kind, ident, d = parse_key(key)
    if kind == "e":
        e = db.query(StudentLessonEvent).filter(StudentLessonEvent.id == ident).first()
        if e is None:
            raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
        return e
    if kind == "s":
        s = db.query(StudentLessonSchedule).filter(StudentLessonSchedule.id == ident).first()
        if s is None or d is None or d.weekday() != s.weekday or d < s.effective_start_date or (s.effective_end_date and d > s.effective_end_date):
            raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
        e = db.query(StudentLessonEvent).filter(StudentLessonEvent.schedule_id == s.id, StudentLessonEvent.event_date == d).first()
        if e is None:
            e = StudentLessonEvent(student_id=s.student_id, schedule_id=s.id, event_date=d, start_time=s.start_time, end_time=s.end_time,
                                   timezone="Asia/Seoul", event_type="regular", status="scheduled", title=s.title, location=s.location)
            db.add(e)
            db.flush()
        return e
    # a 2.0 수업 기록 made before the calendar existed: give it an event so it can be moved or cancelled
    lesson = db.query(Lesson).filter(Lesson.id == ident).first()
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    link = db.query(LessonEventLink).filter(LessonEventLink.lesson_id == lesson.id).first()
    if link:
        return db.query(StudentLessonEvent).filter(StudentLessonEvent.id == link.event_id).first()
    e = StudentLessonEvent(student_id=lesson.student_id, schedule_id=None, event_date=kst_day(lesson.starts_at), start_time=kst_hm(lesson.starts_at),
                           end_time=kst_hm(lesson.ends_at), timezone="Asia/Seoul", event_type="extra", status="scheduled", title=lesson.title)
    db.add(e)
    db.flush()
    db.add(LessonEventLink(lesson_id=lesson.id, event_id=e.id))
    db.flush()
    return e


def lesson_for(db: Session, e: StudentLessonEvent, create: bool) -> Optional[Lesson]:
    link = db.query(LessonEventLink).filter(LessonEventLink.event_id == e.id).first()
    if link:
        return db.query(Lesson).filter(Lesson.id == link.lesson_id).first()
    starts = utc_at(e.event_date, e.start_time)
    linked = {x[0] for x in db.query(LessonEventLink.lesson_id).all()}
    match = next(
        (l for l in db.query(Lesson).filter(Lesson.student_id == e.student_id).all() if l.id not in linked and aware(l.starts_at) == starts),
        None,
    )
    if match is None and not create:
        return None
    if match is None:
        no = db.query(Lesson).filter(Lesson.student_id == e.student_id, Lesson.starts_at < starts).count() + 1
        match = Lesson(student_id=e.student_id, starts_at=starts, ends_at=utc_at(e.event_date, e.end_time), subject="수학",
                       title=e.title or "수업", session_no=no)
        db.add(match)
        db.flush()
    db.add(LessonEventLink(lesson_id=match.id, event_id=e.id))
    db.flush()
    return match


def move_lesson(db: Session, old: StudentLessonEvent, new: StudentLessonEvent) -> None:
    """The 수업 기록 (리포트, 과제) follows the lesson to its new time."""
    link = db.query(LessonEventLink).filter(LessonEventLink.event_id == old.id).first()
    if link is None:
        lesson = lesson_for(db, old, create=False)
        link = db.query(LessonEventLink).filter(LessonEventLink.event_id == old.id).first() if lesson else None
    if link is None:
        return
    link.event_id = new.id
    lesson = db.query(Lesson).filter(Lesson.id == link.lesson_id).first()
    if lesson:
        lesson.starts_at = utc_at(new.event_date, new.start_time)
        lesson.ends_at = utc_at(new.event_date, new.end_time)


class OpenIn(BaseModel):
    key: str


class OpenOut(BaseModel):
    item_key: str
    event_id: int
    lesson_id: int


@router.post("/admin/calendar/open", response_model=OpenOut)
def admin_open(payload: OpenIn, db: Session = Depends(get_db)):
    """리포트·과제를 쓰려고 수업을 열면 2.0 수업 기록과 연결해요 (없으면 만들어요)."""
    e = materialize(db, payload.key)
    if e.status in ("cancelled", "rescheduled"):
        raise HTTPException(status_code=409, detail="취소되거나 옮겨진 수업이에요. 옮겨 간 수업에서 써 주세요.")
    lesson = lesson_for(db, e, create=True)
    db.commit()
    return OpenOut(item_key=f"e{e.id}", event_id=e.id, lesson_id=lesson.id)


class ChangeIn(BaseModel):
    key: str
    scope: Literal["one", "following"] = "one"
    new_date: date
    start_time: str
    end_time: str
    title: Optional[str] = None
    location: Optional[str] = None
    reason: Optional[str] = None
    allow_overlap: bool = False


@router.post("/admin/calendar/change", response_model=Created)
def admin_change(payload: ChangeIn, db: Session = Depends(get_db)):
    start, end = check_times(payload.start_time, payload.end_time)
    kind, ident, occ_date = parse_key(payload.key)
    if payload.scope == "following":
        if kind != "s" and not (kind == "e" and _schedule_of_event(db, ident)) and not (kind == "e" and _origin_schedule(db, ident)):
            raise HTTPException(status_code=422, detail="반복 수업에서만 '이후 전체'를 고를 수 있어요.")
        return change_following(db, payload, start, end)

    e = materialize(db, payload.key)
    if e.status in ("cancelled", "rescheduled"):
        raise HTTPException(status_code=409, detail="취소되거나 이미 옮겨진 수업이에요.")
    same_slot = (e.event_date, e.start_time, e.end_time) == (payload.new_date, start, end)
    if not same_slot and not payload.allow_overlap:
        skip = (f"e{e.id}",) + ((f"s{e.schedule_id}-{e.event_date.isoformat()}",) if e.schedule_id else ())
        found = clashes(db, payload.new_date, start, end, skip=skip)
        if found:
            raise clash_error(db, found)
    before = snap(e)
    if e.schedule_id and e.original_event_id is None:
        # Same as 1.0 reschedule-occurrence: the 정규 date stays as 'rescheduled' and the moved lesson is
        # a new row with no rule (schedule_id NULL) pointing back through original_event_id.
        e.status = "rescheduled"
        new = StudentLessonEvent(student_id=e.student_id, schedule_id=None, event_date=payload.new_date, start_time=start, end_time=end,
                                 timezone="Asia/Seoul", event_type=e.event_type, status="scheduled",
                                 title=(payload.title if payload.title is not None else e.title), location=(payload.location if payload.location is not None else e.location),
                                 memo=e.memo, original_event_id=e.id)
        db.add(new)
        db.flush()
        move_lesson(db, e, new)
        log(db, e.student_id, "move", schedule_id=e.schedule_id, event_id=new.id, before=before, after=snap(new), reason=payload.reason)
        db.commit()
        return Created(item_key=f"e{new.id}")
    e.event_date, e.start_time, e.end_time = payload.new_date, start, end
    if payload.title is not None:
        e.title = payload.title.strip()[:200] or None
    if payload.location is not None:
        e.location = payload.location.strip()[:200] or None
    move_lesson(db, e, e)
    log(db, e.student_id, "move", event_id=e.id, before=before, after=snap(e), reason=payload.reason)
    db.commit()
    return Created(item_key=f"e{e.id}")


def _schedule_of_event(db: Session, event_id: int) -> Optional[int]:
    e = db.query(StudentLessonEvent).filter(StudentLessonEvent.id == event_id).first()
    return e.schedule_id if e else None


def _origin_schedule(db: Session, event_id: int) -> Optional[int]:
    e = db.query(StudentLessonEvent).filter(StudentLessonEvent.id == event_id).first()
    if e is None or not e.original_event_id:
        return None
    orig = db.query(StudentLessonEvent).filter(StudentLessonEvent.id == e.original_event_id).first()
    return orig.schedule_id if orig else None


def occ_date_of(db: Session, key: str) -> Tuple[StudentLessonSchedule, date]:
    kind, ident, d = parse_key(key)
    if kind == "e":
        e = db.query(StudentLessonEvent).filter(StudentLessonEvent.id == ident).first()
        if e is None:
            raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
        sid = e.schedule_id
        d = e.event_date
        if e.original_event_id:  # a moved lesson: 'following' counts from the 정규 date it came from
            orig = db.query(StudentLessonEvent).filter(StudentLessonEvent.id == e.original_event_id).first()
            if orig is not None and orig.schedule_id:
                sid, d = orig.schedule_id, orig.event_date
        if not sid:
            raise HTTPException(status_code=422, detail="반복 수업에서만 '이후 전체'를 고를 수 있어요.")
    else:
        sid = ident
    s = db.query(StudentLessonSchedule).filter(StudentLessonSchedule.id == sid).first()
    if s is None or d is None:
        raise HTTPException(status_code=404, detail="반복 수업을 찾을 수 없어요.")
    return s, d


def change_following(db: Session, payload: ChangeIn, start: str, end: str) -> Created:
    """이후 전체: the old rule stops the day before; a new rule takes over. Lessons already on the
    calendar after that date move by the same number of days so nothing is left behind."""
    s, d = occ_date_of(db, payload.key)
    delta = (payload.new_date - d).days
    new_wd = payload.new_date.weekday()
    if not payload.allow_overlap:
        found = []
        for k in range(8):
            day = payload.new_date + timedelta(days=7 * k)
            if s.effective_end_date and day > s.effective_end_date + timedelta(days=delta):
                break
            found += [o for o in clashes(db, day, start, end) if o.schedule_id != s.id]
        if found:
            raise clash_error(db, found)
    before = {"weekday": WEEKDAYS[s.weekday], "start": s.start_time, "end": s.end_time, "from": s.effective_start_date, "until": s.effective_end_date}
    later = db.query(StudentLessonEvent).filter(StudentLessonEvent.schedule_id == s.id, StudentLessonEvent.event_date >= d).all()
    if d <= s.effective_start_date:
        target = s  # changing from the very first lesson: edit the rule itself
        target.weekday, target.start_time, target.end_time = new_wd, start, end
        target.effective_start_date = payload.new_date
        if target.effective_end_date:
            target.effective_end_date = target.effective_end_date + timedelta(days=delta)
    else:
        target = StudentLessonSchedule(student_id=s.student_id, title=(payload.title.strip()[:200] or None) if payload.title is not None else s.title,
                                       weekday=new_wd, start_time=start, end_time=end, timezone="Asia/Seoul", effective_start_date=payload.new_date,
                                       effective_end_date=(s.effective_end_date + timedelta(days=delta)) if s.effective_end_date else None,
                                       location=(payload.location.strip()[:200] or None) if payload.location is not None else s.location,
                                       memo=s.memo, is_active=True)
        db.add(target)
        db.flush()
        s.effective_end_date = d - timedelta(days=1)
    for e in later:
        e.schedule_id = target.id
        if e.original_event_id is not None:
            continue  # a lesson already moved by hand keeps its own date and time
        e.event_date = e.event_date + timedelta(days=delta)
        if e.status == "scheduled":
            e.start_time, e.end_time = start, end
            move_lesson(db, e, e)
    log(db, s.student_id, "split", "following", schedule_id=target.id, before=before,
        after={"weekday": WEEKDAYS[new_wd], "start": start, "end": end, "from": payload.new_date}, reason=payload.reason)
    db.commit()
    return Created(item_key=f"s{target.id}-{payload.new_date.isoformat()}", schedule=schedule_out(target, datetime.now(KST).date()))


class CancelIn(BaseModel):
    key: str
    scope: Literal["one", "following"] = "one"
    kind: Literal["cancel", "holiday"] = "cancel"  # 취소 | 휴강
    reason: Optional[str] = None


@router.post("/admin/calendar/cancel", response_model=Created)
def admin_cancel(payload: CancelIn, db: Session = Depends(get_db)):
    label = "휴강" if payload.kind == "holiday" else "취소"
    reason = (payload.reason or "").strip()
    if payload.scope == "following":
        s, d = occ_date_of(db, payload.key)
        before = {"until": s.effective_end_date}
        if d <= s.effective_start_date:
            s.is_active = False  # 1.0 '비활성화': nothing left to show, rule kept for the record
        else:
            s.effective_end_date = d - timedelta(days=1)
        for e in db.query(StudentLessonEvent).filter(StudentLessonEvent.schedule_id == s.id, StudentLessonEvent.event_date >= d,
                                                     StudentLessonEvent.status == "scheduled").all():
            e.status = "cancelled"
            e.memo = f"{label}: {reason}"[:500] if reason else label
        log(db, s.student_id, "end", "following", schedule_id=s.id, before=before, after={"until": s.effective_end_date, "active": s.is_active}, reason=f"{label} {reason}".strip())
        db.commit()
        return Created(item_key=payload.key, schedule=schedule_out(s, datetime.now(KST).date()))
    e = materialize(db, payload.key)
    if e.status == "cancelled":
        raise HTTPException(status_code=409, detail="이미 취소된 수업이에요.")
    if e.status == "rescheduled":
        raise HTTPException(status_code=409, detail="옮겨진 수업이에요. 옮겨 간 수업을 취소해 주세요.")
    before = snap(e)
    e.status = "cancelled"
    e.memo = f"{label}: {reason}"[:500] if reason else label
    log(db, e.student_id, payload.kind, event_id=e.id, schedule_id=e.schedule_id, before=before, after=snap(e), reason=reason)
    db.commit()
    return Created(item_key=f"e{e.id}")


class RestoreIn(BaseModel):
    key: str
    allow_overlap: bool = False


@router.post("/admin/calendar/restore", response_model=Created)
def admin_restore(payload: RestoreIn, db: Session = Depends(get_db)):
    """취소·휴강 되돌리기. The 취소 line stays in the history."""
    e = materialize(db, payload.key)
    if e.status != "cancelled":
        raise HTTPException(status_code=409, detail="취소된 수업만 되돌릴 수 있어요.")
    if not payload.allow_overlap:
        found = clashes(db, e.event_date, e.start_time, e.end_time, skip=(f"e{e.id}",))
        if found:
            raise clash_error(db, found)
    before = snap(e)
    e.status = "scheduled"
    e.memo = None
    log(db, e.student_id, "restore", event_id=e.id, schedule_id=e.schedule_id, before=before, after=snap(e))
    db.commit()
    return Created(item_key=f"e{e.id}")


class CompleteIn(BaseModel):
    key: str
    done: bool = True


@router.post("/admin/calendar/complete", response_model=Created)
def admin_complete(payload: CompleteIn, db: Session = Depends(get_db)):
    e = materialize(db, payload.key)
    if e.status in ("cancelled", "rescheduled"):
        raise HTTPException(status_code=409, detail="취소되거나 옮겨진 수업이에요.")
    e.status = "completed" if payload.done else "scheduled"
    db.commit()
    return Created(item_key=f"e{e.id}")


# ---------------------------------------------------------------- 과제 PDF 자료


async def read_material(f: UploadFile) -> Tuple[str, bytes]:
    ctype = (f.content_type or "").lower()
    if (f.filename or "").lower().endswith(".pdf"):
        ctype = "application/pdf"
    if ctype != "application/pdf" and not ctype.startswith("image/"):
        raise HTTPException(status_code=415, detail=f"{f.filename}: PDF나 사진만 올릴 수 있어요.")
    data = await f.read()
    if not data:
        raise HTTPException(status_code=422, detail=f"{f.filename}: 빈 파일이에요.")
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=f"{f.filename}: 파일 하나는 20MB까지 올릴 수 있어요.")
    return ctype, data


@router.post("/admin/assignments/{assignment_id}/materials", response_model=AssignmentOut)
async def admin_add_materials(assignment_id: int, files: List[UploadFile] = File(...), db: Session = Depends(get_db)):
    a = get_assignment_or_404(db, assignment_id)
    if len(files) > 10:
        raise HTTPException(status_code=422, detail="자료는 한 번에 10개까지 올릴 수 있어요.")
    for f in files:
        ctype, data = await read_material(f)
        db.add(AssignmentMaterial(assignment_id=a.id, file_name=(f.filename or "file")[:200], content_type=ctype, size=len(data), data=data))
    db.commit()
    db.expire_all()
    return assignment_out(get_assignment_or_404(db, assignment_id))


@router.delete("/admin/assignments/{assignment_id}/materials/{material_id}", response_model=AssignmentOut)
def admin_remove_material(assignment_id: int, material_id: int, db: Session = Depends(get_db)):
    m = db.query(AssignmentMaterial).filter(AssignmentMaterial.id == material_id, AssignmentMaterial.assignment_id == assignment_id).first()
    if m is None:
        raise HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    db.delete(m)
    db.commit()
    db.expire_all()
    return assignment_out(get_assignment_or_404(db, assignment_id))


def material_response(m: AssignmentMaterial, download: bool = False) -> Response:
    """download=true: 첨부로 내려받기 (휴대폰·태블릿에서 '열기'만 되고 저장이 안 되던 문제)."""
    from urllib.parse import quote

    disp = "attachment" if download else "inline"
    return Response(content=m.data, media_type=m.content_type, headers={"Content-Disposition": f"{disp}; filename*=UTF-8''{quote(m.file_name)}"})


@router.get("/admin/assignment-materials/{material_id}")
def admin_material(material_id: int, db: Session = Depends(get_db)):
    m = db.query(AssignmentMaterial).filter(AssignmentMaterial.id == material_id).first()
    if m is None:
        raise HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    return material_response(m)


@router.get("/students/{student_id}/assignment-materials/{material_id}")
def student_material(student_id: int, material_id: int, download: bool = False, db: Session = Depends(get_db)):
    """StudentSessionMiddleware checks that student_id is the signed-in student; the file must be theirs."""
    m = (
        db.query(AssignmentMaterial)
        .join(Assignment, Assignment.id == AssignmentMaterial.assignment_id)
        .filter(AssignmentMaterial.id == material_id, Assignment.student_id == student_id)
        .first()
    )
    if m is None:
        raise HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    return material_response(m, download)
