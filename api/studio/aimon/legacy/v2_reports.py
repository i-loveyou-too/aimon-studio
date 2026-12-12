"""AIMON 2.0 — learning reports and the parent link (/v2/...)."""

import json
import secrets
from datetime import date, datetime, time, timedelta, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from ..orm import Session, selectinload

from .database import get_db
from .models import Student
from .models_v2 import Assignment, Exam, Lesson, LessonFeedback, ParentLink, Report
from .v2 import (
    KST,
    ExamOut,
    LessonBrief,
    UiStatus,
    aware,
    get_student_or_404,
    late_days,
    lesson_brief,
    now_utc,
    ui_status,
)

from .v2_mock import ReportMock, TrendOut, report_mocks

router = APIRouter(prefix="/v2", tags=["v2-reports"])


# ---------------------------------------------------------------- schemas


class ReportSummary(BaseModel):
    lessons: int
    assignments: int
    on_time: int
    late: int  # handed in after the deadline
    missing: int  # deadline passed, nothing handed in
    waiting: int  # deadline still ahead
    avg_understanding: Optional[float]
    wrong_items: int
    mocks: int = 0  # 모의고사, shared ones only
    teacher_completed: int = 0  # completed by teacher without student submission


class ReportLesson(BaseModel):
    id: int
    starts_at: datetime
    subject: str
    title: str
    session_no: Optional[int]
    topics: Optional[str]
    understanding: Optional[int]
    good: Optional[str]
    fix: Optional[str]
    next_prep: Optional[str]
    wrong_items: List[str]
    mocks: List[str] = []  # 모의고사 titles this lesson went over


class ReportAssignment(BaseModel):
    id: int
    title: str
    due_at: datetime
    status: UiStatus
    late_days: Optional[int]
    submitted_at: Optional[datetime]
    submitted_late: bool
    teacher_completed_at: Optional[datetime] = None


class ReportListItem(BaseModel):
    id: int
    student_id: int
    student_name: str
    title: str
    period_start: date
    period_end: date
    is_published: bool
    published_at: Optional[datetime]


class LessonReportListItem(BaseModel):
    lesson_id: int
    title: str
    subject: str
    starts_at: datetime
    session_no: Optional[int]


class LessonReportOut(LessonReportListItem):
    topics: Optional[str]
    good: Optional[str]
    fix: Optional[str]
    next_prep: Optional[str]
    understanding: Optional[int]
    wrong_items: List[str]


class ReportOut(ReportListItem):
    teacher_comment: Optional[str]
    summary: ReportSummary
    lessons: List[ReportLesson]
    assignments: List[ReportAssignment]
    mocks: List[ReportMock] = []
    mock_trend: Optional[TrendOut] = None  # every shared result up to the end of the period


# ---------------------------------------------------------------- building


def period_bounds(start: date, end: date):
    lo = datetime.combine(start, time.min, KST).astimezone(timezone.utc)
    hi = datetime.combine(end + timedelta(days=1), time.min, KST).astimezone(timezone.utc)
    return lo, hi


def default_title(start: date, end: date) -> str:
    if start.weekday() == 0 and (end - start).days == 6:
        names = ["첫째", "둘째", "셋째", "넷째", "다섯째"]
        nth = (start.day - 1) // 7
        return f"{start.month}월 {names[min(nth, 4)]} 주 리포트"
    if start.day == 1 and (end + timedelta(days=1)).day == 1 and start.month == end.month:
        return f"{start.month}월 리포트"
    return f"{start.month}월 {start.day}일–{end.month}월 {end.day}일 리포트"


def list_item(r: Report, name: str) -> ReportListItem:
    return ReportListItem(
        id=r.id,
        student_id=r.student_id,
        student_name=name,
        title=r.title,
        period_start=r.period_start,
        period_end=r.period_end,
        is_published=r.is_published,
        published_at=aware(r.published_at),
    )


def build_report(db: Session, r: Report) -> ReportOut:
    student = get_student_or_404(db, r.student_id)
    lo, hi = period_bounds(r.period_start, r.period_end)
    now = now_utc()

    lessons = (
        db.query(Lesson)
        .options(selectinload(Lesson.feedback))
        .filter(Lesson.student_id == r.student_id, Lesson.starts_at >= lo, Lesson.starts_at < hi)
        .order_by(Lesson.starts_at)
        .all()
    )
    from .models_mock import MockAttempt, MockExam
    from .models_plus import LessonMock

    mock_titles: dict = {}
    if lessons:
        for lid, title in (
            db.query(LessonMock.lesson_id, MockExam.title)
            .join(MockAttempt, MockAttempt.id == LessonMock.attempt_id)
            .join(MockExam, MockExam.id == MockAttempt.exam_id)
            .filter(LessonMock.lesson_id.in_([l.id for l in lessons]))
            .order_by(LessonMock.id)
            .all()
        ):
            mock_titles.setdefault(lid, []).append(title)

    out_lessons = []
    from .models_wrapup import LessonWrapup
    published_topics = {}
    if lessons:
        wrapups = db.query(LessonWrapup).filter(LessonWrapup.lesson_id.in_([l.id for l in lessons])).all()
        for wrapup in wrapups:
            feedback = next((l.feedback for l in lessons if l.id == wrapup.lesson_id), None)
            if feedback is not None and feedback.is_published and wrapup.status == "published":
                try:
                    published_topics[wrapup.lesson_id] = json.loads(wrapup.report_json or "{}").get("topics")
                except (TypeError, ValueError):
                    pass
    stars = []
    wrong_total = 0
    for l in lessons:
        # Only published feedback, and never the private memo.
        fb = l.feedback if (l.feedback is not None and l.feedback.is_published) else None
        wrong = [w.strip() for w in ((fb.wrong_items if fb else "") or "").split(",") if w.strip()]
        wrong_total += len(wrong)
        if fb and fb.understanding:
            stars.append(fb.understanding)
        out_lessons.append(
            ReportLesson(
                id=l.id,
                starts_at=aware(l.starts_at),
                subject=l.subject,
                title=l.title,
                session_no=l.session_no,
                topics=published_topics.get(l.id) or l.topics,
                understanding=fb.understanding if fb else None,
                good=fb.good if fb else None,
                fix=fb.fix if fb else None,
                next_prep=fb.next_prep if fb else None,
                wrong_items=wrong,
                mocks=mock_titles.get(l.id, []),
            )
        )

    assignments = (
        db.query(Assignment)
        .filter(Assignment.student_id == r.student_id, Assignment.due_at >= lo, Assignment.due_at < hi)
        .order_by(Assignment.due_at)
        .all()
    )
    on_time = late = missing = waiting = teacher_completed = 0
    out_assignments = []
    for a in assignments:
        sub = aware(a.submitted_at)
        due = aware(a.due_at)
        submitted_late = bool(sub and sub > due)
        teacher_done = getattr(a, "teacher_completed_at", None) is not None
        if teacher_done:
            teacher_completed += 1
        elif sub and not submitted_late:
            on_time += 1
        elif sub:
            late += 1
        elif due < now:
            missing += 1
        else:
            waiting += 1
        st = ui_status(a, now)
        out_assignments.append(
            ReportAssignment(
                id=a.id,
                title=a.title,
                due_at=due,
                status=st,
                late_days=late_days(a, now) if st == "late" else None,
                submitted_at=sub,
                submitted_late=submitted_late,
                teacher_completed_at=aware(getattr(a, "teacher_completed_at", None)),
            )
        )

    mocks, mock_trend = report_mocks(db, r.student_id, lo, hi)

    base = list_item(r, student.name)
    return ReportOut(
        **base.model_dump(),
        teacher_comment=r.teacher_comment,
        summary=ReportSummary(
            lessons=len(lessons),
            assignments=len(assignments),
            on_time=on_time,
            late=late,
            missing=missing,
            waiting=waiting,
            avg_understanding=round(sum(stars) / len(stars), 1) if stars else None,
            wrong_items=wrong_total,
            mocks=len(mocks),
            teacher_completed=teacher_completed,
        ),
        lessons=out_lessons,
        assignments=out_assignments,
        mocks=mocks,
        mock_trend=mock_trend,
    )


def get_report_or_404(db: Session, report_id: int) -> Report:
    r = db.query(Report).filter(Report.id == report_id).first()
    if r is None:
        raise HTTPException(status_code=404, detail="리포트를 찾을 수 없어요.")
    return r


# ---------------------------------------------------------------- teacher


@router.get("/admin/reports", response_model=List[ReportListItem])
def admin_reports(student_id: Optional[int] = None, db: Session = Depends(get_db)):
    q = db.query(Report)
    if student_id is not None:
        q = q.filter(Report.student_id == student_id)
    names = {s.id: s.name for s in db.query(Student).all()}
    rows = q.order_by(Report.period_end.desc(), Report.id.desc()).all()
    return [list_item(r, names.get(r.student_id, "알 수 없음")) for r in rows]


class ReportIn(BaseModel):
    student_id: int
    period_start: date
    period_end: date
    title: Optional[str] = None


@router.post("/admin/reports", response_model=ReportOut, status_code=201)
def admin_create_report(payload: ReportIn, db: Session = Depends(get_db)):
    get_student_or_404(db, payload.student_id)
    if payload.period_end < payload.period_start:
        raise HTTPException(status_code=422, detail="끝나는 날이 시작하는 날보다 뒤여야 해요.")
    if (payload.period_end - payload.period_start).days > 92:
        raise HTTPException(status_code=422, detail="리포트 기간은 석 달까지 정할 수 있어요.")
    r = Report(
        student_id=payload.student_id,
        period_start=payload.period_start,
        period_end=payload.period_end,
        title=(payload.title or "").strip() or default_title(payload.period_start, payload.period_end),
    )
    db.add(r)
    db.commit()
    return build_report(db, r)


@router.get("/admin/reports/{report_id}", response_model=ReportOut)
def admin_report(report_id: int, db: Session = Depends(get_db)):
    return build_report(db, get_report_or_404(db, report_id))


class ReportPatch(BaseModel):
    title: Optional[str] = None
    teacher_comment: Optional[str] = None
    is_published: Optional[bool] = None


@router.patch("/admin/reports/{report_id}", response_model=ReportOut)
def admin_update_report(report_id: int, payload: ReportPatch, db: Session = Depends(get_db)):
    r = get_report_or_404(db, report_id)
    data = payload.model_dump(exclude_unset=True)
    if "title" in data:
        if not (data["title"] or "").strip():
            raise HTTPException(status_code=422, detail="리포트 제목을 적어 주세요.")
        r.title = data["title"].strip()
    if "teacher_comment" in data:
        r.teacher_comment = (data["teacher_comment"] or "").strip() or None
    if data.get("is_published") is not None:
        if data["is_published"] and not r.is_published:
            r.published_at = now_utc()
        r.is_published = data["is_published"]
    db.commit()
    return build_report(db, r)


@router.delete("/admin/reports/{report_id}", status_code=204)
def admin_delete_report(report_id: int, db: Session = Depends(get_db)):
    r = get_report_or_404(db, report_id)
    db.delete(r)
    db.commit()
    return Response(status_code=204)


class ParentLinkOut(BaseModel):
    token: Optional[str]
    created_at: Optional[datetime]


@router.get("/admin/students/{student_id}/parent-link", response_model=ParentLinkOut)
def admin_parent_link(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    link = (
        db.query(ParentLink)
        .filter(ParentLink.student_id == student_id, ParentLink.is_active.is_(True))
        .order_by(ParentLink.id.desc())
        .first()
    )
    return ParentLinkOut(token=link.token if link else None, created_at=aware(link.created_at) if link else None)


@router.post("/admin/students/{student_id}/parent-link", response_model=ParentLinkOut)
def admin_issue_parent_link(student_id: int, db: Session = Depends(get_db)):
    """Issue a new link. Any earlier link for this student stops working."""
    get_student_or_404(db, student_id)
    db.query(ParentLink).filter(ParentLink.student_id == student_id).update({ParentLink.is_active: False})
    link = ParentLink(student_id=student_id, token=f"{db.ws.slug}.{secrets.token_urlsafe(18)}")  # STUDIO: the link names its workspace
    db.add(link)
    db.commit()
    return ParentLinkOut(token=link.token, created_at=aware(link.created_at))


# ---------------------------------------------------------------- student


@router.get("/students/{student_id}/reports", response_model=List[ReportListItem])
def student_reports(student_id: int, db: Session = Depends(get_db)):
    student = get_student_or_404(db, student_id)
    rows = (
        db.query(Report)
        .filter(Report.student_id == student_id, Report.is_published.is_(True))
        .order_by(Report.period_end.desc(), Report.id.desc())
        .all()
    )
    return [list_item(r, student.name) for r in rows]


@router.get("/students/{student_id}/reports/{report_id}", response_model=ReportOut)
def student_report(student_id: int, report_id: int, db: Session = Depends(get_db)):
    r = get_report_or_404(db, report_id)
    if r.student_id != student_id or not r.is_published:
        raise HTTPException(status_code=404, detail="리포트를 찾을 수 없어요.")
    return build_report(db, r)


@router.get("/students/{student_id}/lesson-reports", response_model=List[LessonReportListItem])
def student_lesson_reports(student_id: int, db: Session = Depends(get_db)):
    """수업 마무리에서 게시한 개별 수업 리포트. 게시된 feedback만 조회해요."""
    get_student_or_404(db, student_id)
    rows = (
        db.query(Lesson, LessonFeedback)
        .join(LessonFeedback, LessonFeedback.lesson_id == Lesson.id)
        .filter(Lesson.student_id == student_id, LessonFeedback.is_published.is_(True))
        .order_by(Lesson.starts_at.desc(), Lesson.id.desc())
        .all()
    )
    return [LessonReportListItem(lesson_id=lesson.id, title=lesson.title, subject=lesson.subject,
                                 starts_at=aware(lesson.starts_at), session_no=lesson.session_no) for lesson, _ in rows]


@router.get("/students/{student_id}/lesson-reports/{lesson_id}", response_model=LessonReportOut)
def student_lesson_report(student_id: int, lesson_id: int, db: Session = Depends(get_db)):
    """A field allowlist deliberately excludes private_memo and the wrapup draft JSON."""
    row = (
        db.query(Lesson, LessonFeedback)
        .join(LessonFeedback, LessonFeedback.lesson_id == Lesson.id)
        .filter(Lesson.id == lesson_id, Lesson.student_id == student_id, LessonFeedback.is_published.is_(True))
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="수업 리포트를 찾을 수 없어요.")
    lesson, feedback = row
    topics = lesson.topics
    from .models_wrapup import LessonWrapup
    wrapup = db.query(LessonWrapup).filter(LessonWrapup.lesson_id == lesson.id).first()
    if wrapup and wrapup.status == "published" and wrapup.report_json:
        try:
            topics = json.loads(wrapup.report_json).get("topics") or topics
        except (TypeError, ValueError):
            pass
    return LessonReportOut(
        lesson_id=lesson.id, title=lesson.title, subject=lesson.subject,
        starts_at=aware(lesson.starts_at), session_no=lesson.session_no, topics=topics,
        good=feedback.good, fix=feedback.fix, next_prep=feedback.next_prep,
        understanding=feedback.understanding,
        wrong_items=[x for x in (feedback.wrong_items or "").split(",") if x.strip()],
    )


# ---------------------------------------------------------------- parent


class ParentHome(BaseModel):
    student_name: str
    next_lesson: Optional[LessonBrief]
    next_exam: Optional[ExamOut]
    reports: List[ReportListItem]


def student_for_token(db: Session, token: str) -> Student:
    link = db.query(ParentLink).filter(ParentLink.token == token, ParentLink.is_active.is_(True)).first()
    if link is None:
        raise HTTPException(status_code=404, detail="링크가 바뀌었거나 쓸 수 없는 링크예요. 선생님께 새 링크를 받아 주세요.")
    return get_student_or_404(db, link.student_id)


@router.get("/parent/{token}", response_model=ParentHome)
def parent_home(token: str, db: Session = Depends(get_db)):
    student = student_for_token(db, token)
    now = now_utc()
    today = now.astimezone(KST).date()
    nxt = (
        db.query(Lesson)
        .filter(Lesson.student_id == student.id, Lesson.starts_at > now)
        .order_by(Lesson.starts_at)
        .first()
    )
    exam = (
        db.query(Exam)
        .filter(Exam.student_id == student.id, Exam.date >= today)
        .order_by(Exam.date)
        .first()
    )
    reports = (
        db.query(Report)
        .filter(Report.student_id == student.id, Report.is_published.is_(True))
        .order_by(Report.period_end.desc(), Report.id.desc())
        .all()
    )
    return ParentHome(
        student_name=student.name,
        next_lesson=lesson_brief(nxt) if nxt else None,
        next_exam=ExamOut(id=exam.id, title=exam.title, date=exam.date, days_left=(exam.date - today).days) if exam else None,
        reports=[list_item(r, student.name) for r in reports],
    )


@router.get("/parent/{token}/reports/{report_id}", response_model=ReportOut)
def parent_report(token: str, report_id: int, db: Session = Depends(get_db)):
    student = student_for_token(db, token)
    r = get_report_or_404(db, report_id)
    if r.student_id != student.id or not r.is_published:
        raise HTTPException(status_code=404, detail="리포트를 찾을 수 없어요.")
    return build_report(db, r)
