"""AIMON 2.0 API — everything lives under /v2 so the 1.0 endpoints keep working unchanged."""

from datetime import date, datetime, time, timedelta, timezone
from typing import List, Literal, Optional
from urllib.parse import quote
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel
from ..orm import Session, selectinload

from .database import get_db
from .models import Student
from .models_v2 import Assignment, Exam, Lesson, LessonFeedback, ScheduleItem, Submission
from . import student_auth
from . import models_mock  # noqa: F401 - adds Assignment.mock_task / mock_attempt and the 모의고사 tables
from . import models_plus  # noqa: F401 - exam kind/end_date, FIX/PATCH, lesson notes, AI log
from . import models_textbook  # noqa: F401 - 교재, 학생 주교재, 과제 교재 범위
from . import models_calendar  # noqa: F401 - 캘린더 연결, 변경 기록, 과제 PDF 자료
from .textbook_common import TextbookRange, attach_textbook, check_range, default_title, textbook_fields

KST = ZoneInfo("Asia/Seoul")
MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_FILES = 15

router = APIRouter(prefix="/v2", tags=["v2"])


# ---------------------------------------------------------------- helpers


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def aware(dt: Optional[datetime]) -> Optional[datetime]:
    """SQLite hands back naive datetimes; treat them as UTC."""
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def to_utc(dt: datetime) -> datetime:
    """Store everything in UTC. A naive time from the client is read as Korean time."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=KST)
    return dt.astimezone(timezone.utc)


def kst_date(dt: datetime) -> date:
    return aware(dt).astimezone(KST).date()


def get_student_or_404(db: Session, student_id: int) -> Student:
    student = db.query(Student).filter(Student.id == student_id).first()
    if student is None:
        raise HTTPException(status_code=404, detail="학생을 찾을 수 없어요.")
    return student


def current_v2_student(request: Request, db: Session = Depends(get_db)) -> Student:
    """Resolve the same server-side student session used by AIMON 1.0."""
    return student_auth.get_current_student_from_cookie(db, request)


ASSIGNMENT_LOADS = (
    selectinload(Assignment.submissions),
    selectinload(Assignment.lesson),
    selectinload(Assignment.mock_task),
    selectinload(Assignment.mock_attempt),
    selectinload(Assignment.fixpatch),
    selectinload(Assignment.textbook_ref),
)


def get_assignment_or_404(db: Session, assignment_id: int) -> Assignment:
    assignment = (
        db.query(Assignment)
        .options(*ASSIGNMENT_LOADS)
        .filter(Assignment.id == assignment_id)
        .first()
    )
    if assignment is None:
        raise HTTPException(status_code=404, detail="과제를 찾을 수 없어요.")
    return assignment


UiStatus = Literal["pending", "late", "review", "resubmit", "done"]


def ui_status(a: Assignment, now: datetime) -> str:
    if a.status == "submitted":
        return "review"
    if a.status == "resubmit":
        return "resubmit"
    if a.status == "done":
        return "done"
    return "late" if aware(a.due_at) < now else "pending"


def late_days(a: Assignment, now: datetime) -> int:
    return max(1, (now.astimezone(KST).date() - kst_date(a.due_at)).days)


def files_label(subs: List[Submission]) -> str:
    pdf = sum(1 for s in subs if s.content_type == "application/pdf")
    img = sum(1 for s in subs if s.content_type.startswith("image/"))
    parts = []
    if pdf:
        parts.append(f"PDF {pdf}개")
    if img:
        parts.append(f"사진 {img}장")
    return ", ".join(parts)


def submission_time(sub: Submission) -> Optional[datetime]:
    """When the file was handed in: the batch stamp, or the upload time for older rows."""
    return aware(sub.submitted_at) or aware(sub.created_at)


def submission_is_new(sub: Submission, a: Assignment, include_teacher: bool = False) -> bool:
    """학생이 낸 파일 중 선생님이 마지막으로 확인(검토)한 뒤에 들어온 것.
    선생님 대리 등록은 '새 제출' 알림에서는 빼지만(include_teacher=False), CLASS에서는 아직 함께 볼 풀이로 다뤄요."""
    if not include_teacher and (sub.submitted_by or "student") != "student":
        return False
    seen = aware(a.reviewed_at)
    t = submission_time(sub)
    return seen is None or (t is not None and t > seen)


def latest_student_batch(a: Assignment) -> List[Submission]:
    subs = [s for s in a.submissions if (s.submitted_by or "student") == "student"]
    if not subs:
        return []
    last = max(submission_time(s) for s in subs)
    return [s for s in subs if submission_time(s) == last]


def lesson_label(lesson: Optional[Lesson]) -> Optional[str]:
    if lesson is None:
        return None
    d = kst_date(lesson.starts_at)
    return f"{d.month}월 {d.day}일 수업"


# ---------------------------------------------------------------- schemas


class SubmissionOut(BaseModel):
    id: int
    file_name: str
    content_type: str
    size: int
    created_at: datetime
    submitted_at: Optional[datetime] = None
    submitted_by: str = "student"
    batch_at: Optional[datetime] = None  # 한 번에 낸 파일끼리 같은 값 (제출 이력 묶음)
    is_new: bool = False  # 선생님이 마지막으로 확인한 뒤 학생이 새로 낸 파일
    can_cancel: bool = False  # 학생이 방금 낸 묶음(아직 확인 전)만 취소 가능


class AssignmentOut(BaseModel):
    id: int
    student_id: int
    lesson_id: Optional[int]
    lesson_label: Optional[str]
    title: str
    description: Optional[str]
    due_at: datetime
    status: UiStatus
    late_days: Optional[int]
    teacher_memo: Optional[str]
    submitted_at: Optional[datetime]
    reviewed_at: Optional[datetime]
    teacher_completed_at: Optional[datetime]
    files_label: str
    submissions: List[SubmissionOut]
    new_submission_count: int = 0  # 선생님이 아직 확인하지 않은 학생 추가 제출 파일 수
    kind: Literal["basic", "mock"] = "basic"  # mock = 모의고사, handed in on its own screen
    series: Optional[str] = None  # FIX | PATCH
    series_no: Optional[int] = None
    source_label: Optional[str] = None  # "실전 모의고사 2회 21, 29번"
    textbook_id: Optional[int] = None
    textbook_label: Optional[str] = None  # "수능특강 수학Ⅰ, 42–51쪽, 12–30번"
    textbook_range: Optional[dict] = None  # {unit, page_from, page_to, problems} for editing
    materials: List["MaterialOut"] = []  # 선생님이 같이 준 PDF·사진
    mock_ready: bool = False  # 모의고사 과제에 시험지가 연결됐는지
    mock_exam_title: Optional[str] = None
    # 모의고사 시험지·해설지 파일. 해설지는 학생이 열 수 있을 때만 (결과를 낸 뒤 — student_mock_file과 같은 규칙).
    mock_files: List["MockPaperOut"] = []
    hidden_at: Optional[datetime] = None  # 숨김 (학생에게 안 보임)
    cancelled_at: Optional[datetime] = None  # 취소
    cancel_reason: Optional[str] = None
    priority: Optional[str] = None  # high | low


class MaterialOut(BaseModel):
    id: int
    file_name: str
    content_type: str
    size: int


class MockPaperOut(BaseModel):
    id: int
    purpose: Literal["paper", "solution"]
    file_name: str
    content_type: str
    size: int


AssignmentOut.model_rebuild()


def mock_paper_fields(a: Assignment) -> dict:
    """모의고사 과제의 시험지(+열 수 있으면 해설지). 답안 입력 화면에 가지 않아도 열고 받을 수 있게.
    파일 바이트는 읽지 않아요 (data는 deferred)."""
    task = getattr(a, "mock_task", None)
    if task is None or task.exam_id is None:
        return {}
    from ..orm import inspect as sa_inspect

    from .models_mock import MockExam, MockFile

    session = sa_inspect(a).session
    exam = session.get(MockExam, task.exam_id) if session is not None else None
    if exam is None:
        return {}
    if exam.owner_student_id is not None and exam.owner_student_id != a.student_id:
        return {"mock_exam_title": exam.title}
    att = getattr(a, "mock_attempt", None)
    solution_open = att is not None and (att.result_submitted_at is not None or att.status == "confirmed")
    purposes = ("paper", "solution") if solution_open else ("paper",)
    files = (
        session.query(MockFile.id, MockFile.purpose, MockFile.file_name, MockFile.content_type, MockFile.size)
        .filter(MockFile.exam_id == exam.id, MockFile.attempt_id.is_(None), MockFile.purpose.in_(purposes))
        .order_by(MockFile.id)
        .all()
    )
    files = sorted(files, key=lambda f: 0 if f.purpose == "paper" else 1)  # 시험지 먼저
    return {
        "mock_exam_title": exam.title,
        "mock_files": [MockPaperOut(id=f.id, purpose=f.purpose, file_name=f.file_name, content_type=f.content_type, size=f.size) for f in files],
    }


def mock_label(a: Assignment) -> str:
    att = getattr(a, "mock_attempt", None)
    if att is None or (att.result_submitted_at is None and att.status != "confirmed"):
        return ""
    extra_files = sum(1 for f in att.files if f.purpose == "assignment")
    if att.status == "confirmed" and att.final_score is not None:
        label = f"모의고사 {att.final_score}점"
    elif att.answers:
        label = "답안 입력"
    elif att.reported_score is not None:
        label = f"점수 {att.reported_score}점"
    else:
        label = "시험지 제출"
    return f"{label} · 과제 첨부 {extra_files}개" if extra_files else label


def fixpatch_fields(a: Assignment) -> dict:
    fp = getattr(a, "fixpatch", None)
    if fp is None:
        return {}
    import json as _json

    from .v2_fixpatch import source_label  # local import: v2_fixpatch imports this module

    try:
        sources = _json.loads(fp.sources) if fp.sources else []
    except ValueError:
        sources = []
    return {"series": fp.series, "series_no": fp.no, "source_label": source_label(sources)}


def assignment_out(a: Assignment, now: Optional[datetime] = None) -> AssignmentOut:
    now = now or now_utc()
    st = ui_status(a, now)
    cancellable = {x.id for x in latest_student_batch(a)}
    return AssignmentOut(
        id=a.id,
        student_id=a.student_id,
        lesson_id=a.lesson_id,
        lesson_label=lesson_label(a.lesson),
        title=a.title,
        description=a.description,
        due_at=aware(a.due_at),
        status=st,
        late_days=late_days(a, now) if st == "late" else None,
        teacher_memo=a.teacher_memo,
        submitted_at=aware(a.submitted_at),
        reviewed_at=aware(a.reviewed_at),
        teacher_completed_at=aware(getattr(a, "teacher_completed_at", None)),
        files_label=mock_label(a) if getattr(a, "mock_task", None) is not None else files_label(a.submissions),
        kind="mock" if getattr(a, "mock_task", None) is not None else "basic",
        mock_ready=bool(getattr(a, "mock_task", None) and a.mock_task.exam_id is not None),
        **mock_paper_fields(a),
        **fixpatch_fields(a),
        **textbook_fields(a),
        submissions=[
            SubmissionOut(
                id=s.id, file_name=s.file_name, content_type=s.content_type, size=s.size, created_at=aware(s.created_at),
                submitted_at=aware(s.submitted_at), submitted_by=s.submitted_by,
                batch_at=submission_time(s), is_new=submission_is_new(s, a),
                can_cancel=a.status == "submitted" and s.id in cancellable and submission_is_new(s, a),
            )
            for s in a.submissions
        ],
        new_submission_count=sum(1 for s in a.submissions if submission_is_new(s, a)) if a.status != "assigned" else 0,
        materials=[
            MaterialOut(id=m.id, file_name=m.file_name, content_type=m.content_type, size=m.size)
            for m in models_calendar.materials_of(a)
        ],
        hidden_at=aware(getattr(a, "hidden_at", None)),
        cancelled_at=aware(getattr(a, "cancelled_at", None)),
        cancel_reason=getattr(a, "cancel_reason", None),
        priority=getattr(a, "priority", None),
    )


class DayItem(BaseModel):
    kind: str  # school | academy | self | lesson | exam | etc
    title: str
    note: Optional[str]
    start: str  # HH:MM (KST)
    end: Optional[str]
    lesson_id: Optional[int] = None
    schedule_item_id: Optional[int] = None


class WeekDay(BaseModel):
    date: date
    has_lesson: bool
    has_due: bool
    has_exam: bool
    items: List[DayItem]


class WeekOut(BaseModel):
    start: date
    today: date
    days: List[WeekDay]


class ExamOut(BaseModel):
    id: int
    title: str
    date: date
    days_left: int


class FeedbackOut(BaseModel):
    understanding: Optional[int]
    good: Optional[str]
    fix: Optional[str]
    wrong_items: List[str]
    wrong_note: Optional[str]
    next_prep: Optional[str]


class LessonBrief(BaseModel):
    id: int
    starts_at: datetime
    ends_at: datetime
    subject: str
    title: str
    session_no: Optional[int]


class LessonDetailOut(LessonBrief):
    topics: Optional[str]
    materials: Optional[str]
    feedback: Optional[FeedbackOut]
    assignments: List[AssignmentOut]
    next_lesson: Optional[LessonBrief]


def lesson_brief(l: Lesson) -> LessonBrief:
    return LessonBrief(
        id=l.id,
        starts_at=aware(l.starts_at),
        ends_at=aware(l.ends_at),
        subject=l.subject,
        title=l.title,
        session_no=l.session_no,
    )


# ---------------------------------------------------------------- student


@router.get("/students/{student_id}/week", response_model=WeekOut)
def student_week(student_id: int, start: Optional[date] = None, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    today = now_utc().astimezone(KST).date()
    week_start = start or today
    week_start = week_start - timedelta(days=week_start.weekday())
    week_end = week_start + timedelta(days=7)

    start_utc = datetime.combine(week_start, time.min, KST).astimezone(timezone.utc)
    end_utc = datetime.combine(week_end, time.min, KST).astimezone(timezone.utc)

    schedule = db.query(ScheduleItem).filter(ScheduleItem.student_id == student_id).all()
    lessons = (
        db.query(Lesson)
        .filter(Lesson.student_id == student_id, Lesson.starts_at >= start_utc, Lesson.starts_at < end_utc)
        .all()
    )
    # A 내신 can run several days (end_date), so take every exam that overlaps the week.
    exams = [
        e
        for e in db.query(Exam).filter(Exam.student_id == student_id, Exam.date < week_end).all()
        if (getattr(e, "end_date", None) or e.date) >= week_start
    ]
    dues = (
        db.query(Assignment)
        .filter(
            Assignment.student_id == student_id,
            Assignment.status != "done",
            Assignment.due_at >= start_utc,
            Assignment.due_at < end_utc,
        )
        .all()
    )

    days = []
    for i in range(7):
        d = week_start + timedelta(days=i)
        items: List[DayItem] = []
        for s in schedule:
            if (s.date is not None and s.date == d) or (s.date is None and s.weekday == d.weekday()):
                items.append(
                    DayItem(
                        kind=s.kind,
                        title=s.title,
                        note=s.note,
                        start=s.start_time.strftime("%H:%M"),
                        end=s.end_time.strftime("%H:%M"),
                        schedule_item_id=s.id,
                    )
                )
        day_lessons = [l for l in lessons if kst_date(l.starts_at) == d]
        for l in day_lessons:
            note = l.title if l.session_no is None else f"{l.title}"
            items.append(
                DayItem(
                    kind="lesson",
                    title=f"림쌤 수학 {l.session_no}회차" if l.session_no else "림쌤 수학",
                    note=note,
                    start=aware(l.starts_at).astimezone(KST).strftime("%H:%M"),
                    end=aware(l.ends_at).astimezone(KST).strftime("%H:%M"),
                    lesson_id=l.id,
                )
            )
        day_exams = [e for e in exams if e.date <= d <= (getattr(e, "end_date", None) or e.date)]
        for e in day_exams:
            span = getattr(e, "end_date", None)
            note = f"{(d - e.date).days + 1}일째" if span else None
            items.append(DayItem(kind="exam", title=e.title, note=note, start="", end=None))
        items.sort(key=lambda it: it.start or "99")
        days.append(
            WeekDay(
                date=d,
                has_lesson=bool(day_lessons),
                has_due=any(kst_date(a.due_at) == d for a in dues),
                has_exam=bool(day_exams) or any(it.kind == "exam" for it in items),
                items=items,
            )
        )
    return WeekOut(start=week_start, today=today, days=days)


@router.get("/students/{student_id}/assignments", response_model=List[AssignmentOut])
def student_assignments(student_id: int, db: Session = Depends(get_db)):
    """Everything the student still has to act on, plus work waiting for the teacher."""
    get_student_or_404(db, student_id)
    rows = (
        db.query(Assignment)
        .options(*ASSIGNMENT_LOADS)
        .filter(Assignment.student_id == student_id, Assignment.status != "done")
        .order_by(Assignment.due_at)
        .all()
    )
    now = now_utc()
    order = {"late": 0, "resubmit": 1, "pending": 2, "review": 3}
    out = [assignment_out(a, now) for a in rows]
    out.sort(key=lambda a: (order.get(a.status, 9), a.due_at))
    return out


@router.get("/students/{student_id}/next-exam", response_model=Optional[ExamOut])
def student_next_exam(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    today = now_utc().astimezone(KST).date()
    live = [
        e
        for e in db.query(Exam).filter(Exam.student_id == student_id).order_by(Exam.date).all()
        if (getattr(e, "end_date", None) or e.date) >= today
    ]
    if not live:
        return None
    exam = live[0]
    return ExamOut(id=exam.id, title=exam.title, date=exam.date, days_left=max(0, (exam.date - today).days))


class ScheduleIn(BaseModel):
    kind: Literal["school", "academy", "self", "etc"] = "self"
    title: str
    note: Optional[str] = None
    weekday: Optional[int] = None
    date: Optional[date] = None
    start_time: time
    end_time: time


@router.post("/students/{student_id}/schedule", status_code=201)
def add_schedule(student_id: int, payload: ScheduleIn, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    if (payload.weekday is None) == (payload.date is None):
        raise HTTPException(status_code=422, detail="요일 반복 또는 날짜 중 하나만 정해 주세요.")
    if payload.weekday is not None and not 0 <= payload.weekday <= 6:
        raise HTTPException(status_code=422, detail="요일은 0(월)부터 6(일)까지예요.")
    if payload.end_time <= payload.start_time:
        raise HTTPException(status_code=422, detail="끝나는 시간이 시작 시간보다 늦어야 해요.")
    item = ScheduleItem(student_id=student_id, **payload.model_dump())
    db.add(item)
    db.commit()
    return {"id": item.id}


@router.delete("/students/{student_id}/schedule/{item_id}", status_code=204)
def delete_schedule(student_id: int, item_id: int, db: Session = Depends(get_db)):
    item = (
        db.query(ScheduleItem)
        .filter(ScheduleItem.id == item_id, ScheduleItem.student_id == student_id)
        .first()
    )
    if item is None:
        raise HTTPException(status_code=404, detail="일정을 찾을 수 없어요.")
    db.delete(item)
    db.commit()
    return Response(status_code=204)


@router.get("/lessons/{lesson_id}", response_model=LessonDetailOut)
def lesson_detail(lesson_id: int, student_id: int, db: Session = Depends(get_db)):
    lesson = (
        db.query(Lesson)
        .options(
            selectinload(Lesson.feedback),
            selectinload(Lesson.assignments).selectinload(Assignment.submissions),
        )
        .filter(Lesson.id == lesson_id, Lesson.student_id == student_id)
        .first()
    )
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")

    next_lesson = (
        db.query(Lesson)
        .filter(Lesson.student_id == student_id, Lesson.starts_at > lesson.starts_at)
        .order_by(Lesson.starts_at)
        .first()
    )
    fb = lesson.feedback
    feedback = None
    if fb is not None and fb.is_published:
        feedback = FeedbackOut(
            understanding=fb.understanding,
            good=fb.good,
            fix=fb.fix,
            wrong_items=[w.strip() for w in (fb.wrong_items or "").split(",") if w.strip()],
            wrong_note=fb.wrong_note,
            next_prep=fb.next_prep,
        )
    now = now_utc()
    base = lesson_brief(lesson)
    return LessonDetailOut(
        **base.model_dump(),
        topics=lesson.topics,
        materials=lesson.materials,
        feedback=feedback,
        assignments=[assignment_out(a, now) for a in sorted(lesson.assignments, key=lambda a: a.due_at)],
        next_lesson=lesson_brief(next_lesson) if next_lesson else None,
    )


@router.post("/assignments/{assignment_id}/submissions", response_model=AssignmentOut)
async def submit_files(
    assignment_id: int,
    student_id: int = Form(...),
    files: List[UploadFile] = File(...),
    current_student: Student = Depends(current_v2_student),
    db: Session = Depends(get_db),
):
    if current_student.id != student_id:
        raise HTTPException(status_code=403, detail="내 과제만 제출할 수 있어요.")
    assignment = get_assignment_or_404(db, assignment_id)
    if assignment.student_id != student_id:
        raise HTTPException(status_code=403, detail="내 과제만 제출할 수 있어요.")
    if assignment.mock_task is not None:
        raise HTTPException(status_code=409, detail="모의고사는 모의고사 화면에서 내 주세요.")
    if assignment.status == "done":
        raise HTTPException(status_code=409, detail="이미 확인이 끝난 과제예요.")
    if assignment.cancelled_at is not None or assignment.deleted_at is not None:
        raise HTTPException(status_code=409, detail="취소된 과제예요.")
    if not files:
        raise HTTPException(status_code=422, detail="파일을 하나 이상 골라 주세요.")
    if len(files) > MAX_FILES:
        raise HTTPException(status_code=422, detail=f"한 번에 {MAX_FILES}개까지 올릴 수 있어요.")

    # 모두 검사한 뒤에 한꺼번에 넣어요: 하나라도 잘못되면 아무것도 바뀌지 않고, 이미 낸 파일은 절대 지우거나 덮어쓰지 않아요.
    stamp = now_utc()
    rows = []
    for f in files:
        ctype = (f.content_type or "").lower()
        if ctype != "application/pdf" and not ctype.startswith("image/"):
            raise HTTPException(status_code=415, detail=f"{f.filename}: PDF나 사진만 올릴 수 있어요.")
        data = await f.read()
        if len(data) > MAX_FILE_BYTES:
            raise HTTPException(status_code=413, detail=f"{f.filename}: 파일 하나는 20MB까지 올릴 수 있어요.")
        if not data:
            raise HTTPException(status_code=422, detail=f"{f.filename}: 빈 파일이에요.")
        rows.append(
            Submission(
                assignment_id=assignment.id,
                file_name=(f.filename or "file")[:200],
                content_type=ctype,
                size=len(data),
                data=data,
                submitted_at=stamp,
                submitted_by="student",
            )
        )
    db.add_all(rows)

    # Uploading is submitting — no extra confirm step.
    # 확인 대기 중 추가 제출: 처음 낸 시각(제때 냈는지)은 그대로 두고 파일만 더해요.
    if assignment.status != "submitted" or assignment.submitted_at is None:
        assignment.submitted_at = stamp
    assignment.status = "submitted"
    db.commit()
    db.refresh(assignment)
    return assignment_out(get_assignment_or_404(db, assignment.id))


@router.delete("/submissions/{submission_id}", response_model=AssignmentOut)
def cancel_submission(submission_id: int, student_id: int, db: Session = Depends(get_db)):
    sub = db.query(Submission).filter(Submission.id == submission_id).first()
    if sub is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    assignment = get_assignment_or_404(db, sub.assignment_id)
    if assignment.student_id != student_id:
        raise HTTPException(status_code=403, detail="내 과제만 바꿀 수 있어요.")
    if assignment.status != "submitted":
        raise HTTPException(status_code=409, detail="선생님이 확인한 뒤에는 취소할 수 없어요.")
    # 제출 이력 보존: 방금 낸 묶음(선생님 확인 전)만 취소할 수 있어요. 예전 제출·선생님 대리 등록은 남겨요.
    if sub.id not in {x.id for x in latest_student_batch(assignment)} or not submission_is_new(sub, assignment):
        raise HTTPException(status_code=409, detail="예전에 낸 파일은 제출 기록으로 남아요. 방금 올린 파일만 취소할 수 있어요.")
    db.delete(sub)
    db.flush()
    db.refresh(assignment)
    remaining = list(assignment.submissions)
    if not remaining:
        assignment.status = "resubmit" if assignment.teacher_memo else "assigned"
        assignment.submitted_at = None
    elif assignment.reviewed_at is not None and not any(submission_is_new(x, assignment) for x in remaining):
        # 다시 내기 요청 뒤 추가로 낸 묶음을 취소: 요청 상태로 돌아가고, 예전 제출 기록은 그대로.
        assignment.status = "resubmit"
        assignment.submitted_at = max((submission_time(x) for x in remaining), default=None)
    db.commit()
    return assignment_out(get_assignment_or_404(db, assignment.id))


@router.get("/submissions/{submission_id}/file")
def submission_file(
    submission_id: int,
    download: bool = False,
    current_student: Student = Depends(current_v2_student),
    db: Session = Depends(get_db),
):
    sub = db.query(Submission).filter(Submission.id == submission_id).first()
    if sub is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    assignment = db.query(Assignment).filter(Assignment.id == sub.assignment_id).first()
    if assignment is None or assignment.student_id != current_student.id:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    return submission_file_response(sub, download)


@router.get("/admin/submissions/{submission_id}/file")
def admin_submission_file(submission_id: int, db: Session = Depends(get_db)):
    """Teacher downloads are protected by AdminSessionMiddleware."""
    sub = db.query(Submission).filter(Submission.id == submission_id).first()
    if sub is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    return submission_file_response(sub)


def submission_file_response(sub: Submission, download: bool = False) -> Response:
    disp = "attachment" if download else "inline"
    return Response(
        content=sub.data,
        media_type=sub.content_type,
        headers={"Content-Disposition": f"{disp}; filename*=UTF-8''{quote(sub.file_name)}"},
    )


# ---------------------------------------------------------------- teacher


class AdminAssignmentOut(AssignmentOut):
    student_name: str
    submit_rate_4w: Optional[int]  # percent
    usual_timing: Optional[str]


def timing_label(hours_before_due: float) -> str:
    if hours_before_due >= 48:
        return "마감 이틀 전"
    if hours_before_due >= 12:
        return "마감 전날"
    if hours_before_due >= 0:
        return "마감 당일"
    return "마감 지나서"


def student_stats(rows: List[Assignment], now: datetime) -> dict:
    """Per-student submit rate over the last 4 weeks and usual submit timing."""
    stats: dict = {}
    since = now - timedelta(days=28)
    by_student: dict = {}
    for a in rows:
        by_student.setdefault(a.student_id, []).append(a)
    for sid, items in by_student.items():
        due_recent = [a for a in items if since <= aware(a.due_at) <= now]
        on_time = [a for a in due_recent if a.submitted_at and aware(a.submitted_at) <= aware(a.due_at)]
        rate = round(len(on_time) / len(due_recent) * 100) if due_recent else None
        gaps = [
            (aware(a.due_at) - aware(a.submitted_at)).total_seconds() / 3600
            for a in items
            if a.submitted_at is not None
        ]
        usual = timing_label(sorted(gaps)[len(gaps) // 2]) if gaps else None
        stats[sid] = (rate, usual)
    return stats


@router.get("/admin/assignments", response_model=List[AdminAssignmentOut])
def admin_assignments(db: Session = Depends(get_db)):
    rows = (
        db.query(Assignment)
        .options(*ASSIGNMENT_LOADS)
        .order_by(Assignment.due_at)
        .all()
    )
    names = {s.id: s.name for s in db.query(Student).all()}
    now = now_utc()
    stats = student_stats(rows, now)
    # Hide work that was confirmed more than two weeks ago so the list stays short.
    cutoff = now - timedelta(days=14)
    out = []
    for a in rows:
        if a.status == "done" and a.reviewed_at and aware(a.reviewed_at) < cutoff:
            continue
        base = assignment_out(a, now)
        rate, usual = stats.get(a.student_id, (None, None))
        out.append(
            AdminAssignmentOut(
                **base.model_dump(),
                student_name=names.get(a.student_id, "알 수 없음"),
                submit_rate_4w=rate,
                usual_timing=usual,
            )
        )
    return out


class AssignmentIn(BaseModel):
    client_request_id: Optional[str] = None
    student_id: int
    lesson_id: Optional[int] = None
    title: str = ""  # may be empty when a textbook range is given
    description: Optional[str] = None
    due_at: datetime
    textbook: Optional[TextbookRange] = None


@router.post("/admin/assignments", response_model=AssignmentOut, status_code=201)
def admin_create_assignment(payload: AssignmentIn, db: Session = Depends(get_db)):
    if payload.client_request_id:
        existing = db.query(Assignment).filter(Assignment.client_request_id == payload.client_request_id).first()
        if existing is not None:
            if existing.student_id != payload.student_id:
                raise HTTPException(status_code=409, detail="요청 식별자가 다른 학생 과제에 사용됐어요.")
            return assignment_out(existing)
    get_student_or_404(db, payload.student_id)
    title = payload.title.strip()
    if payload.textbook is not None:
        book = check_range(db, payload.textbook)
        title = title or default_title(book, payload.textbook)
    if not title:
        raise HTTPException(status_code=422, detail="과제 이름을 적어 주세요.")
    a = Assignment(
        student_id=payload.student_id,
        client_request_id=payload.client_request_id,
        lesson_id=payload.lesson_id,
        title=title[:150],
        description=payload.description,
        due_at=to_utc(payload.due_at),
    )
    db.add(a)
    db.flush()
    if payload.textbook is not None:
        attach_textbook(db, a, payload.textbook)
    db.commit()
    return assignment_out(get_assignment_or_404(db, a.id))


class ReviewIn(BaseModel):
    action: Literal["confirm", "resubmit"]
    memo: Optional[str] = None


@router.post("/admin/assignments/{assignment_id}/review", response_model=AssignmentOut)
def admin_review(assignment_id: int, payload: ReviewIn, db: Session = Depends(get_db)):
    a = get_assignment_or_404(db, assignment_id)
    if a.mock_task is not None:
        raise HTTPException(status_code=409, detail="모의고사는 성적 확인 화면에서 확정해 주세요.")
    if payload.action == "confirm":
        a.status = "done"
    else:
        if not (payload.memo or "").strip():
            raise HTTPException(status_code=422, detail="다시 내 달라고 할 때는 이유를 한 줄 남겨 주세요.")
        a.status = "resubmit"
    if payload.memo is not None:
        a.teacher_memo = payload.memo.strip() or None
    a.reviewed_at = now_utc()
    db.commit()
    return assignment_out(get_assignment_or_404(db, a.id))


class ReassignIn(BaseModel):
    due_at: datetime


@router.post("/admin/assignments/{assignment_id}/reassign", response_model=AssignmentOut)
def admin_reassign(assignment_id: int, payload: ReassignIn, db: Session = Depends(get_db)):
    a = get_assignment_or_404(db, assignment_id)
    if a.status == "done":
        raise HTTPException(status_code=409, detail="확인이 끝난 과제는 다시 낼 수 없어요.")
    new_due = to_utc(payload.due_at)
    if new_due <= now_utc():
        raise HTTPException(status_code=422, detail="새 마감은 지금보다 뒤여야 해요.")
    if a.original_due_at is None:
        a.original_due_at = a.due_at
    a.due_at = new_due
    if a.mock_task is not None:
        task = db.query(models_mock.MockTask).filter(models_mock.MockTask.id == a.mock_task.id).first()
        # The assignment's due date is the last required piece, so move that piece.
        if task.note_mode == "required" and task.note_due_at is not None:
            task.note_due_at = new_due
            if aware(task.result_due_at) > new_due:
                task.result_due_at = new_due
        else:
            task.result_due_at = new_due
    if a.status != "resubmit":
        a.status = "assigned"
    db.commit()
    return assignment_out(get_assignment_or_404(db, a.id))


@router.get("/admin/students/{student_id}/lessons", response_model=List[LessonBrief])
def admin_student_lessons(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    rows = db.query(Lesson).filter(Lesson.student_id == student_id).order_by(Lesson.starts_at.desc()).limit(20).all()
    return [lesson_brief(l) for l in rows]


class LessonIn(BaseModel):
    student_id: int
    starts_at: datetime
    ends_at: datetime
    subject: str
    title: str
    session_no: Optional[int] = None  # empty = next number for this student
    topics: Optional[str] = None
    materials: Optional[str] = None
    repeat_weeks: int = 0  # also create the same slot for N more weeks


@router.post("/admin/lessons", response_model=List[LessonBrief], status_code=201)
def admin_create_lesson(payload: LessonIn, db: Session = Depends(get_db)):
    get_student_or_404(db, payload.student_id)
    if payload.ends_at <= payload.starts_at:
        raise HTTPException(status_code=422, detail="끝나는 시간이 시작 시간보다 늦어야 해요.")
    if not 0 <= payload.repeat_weeks <= 12:
        raise HTTPException(status_code=422, detail="반복은 12주까지 할 수 있어요.")
    if not payload.title.strip():
        raise HTTPException(status_code=422, detail="수업 제목을 적어 주세요.")

    session_no = payload.session_no
    if session_no is None:
        last = (
            db.query(Lesson.session_no)
            .filter(Lesson.student_id == payload.student_id, Lesson.session_no.isnot(None))
            .order_by(Lesson.session_no.desc())
            .first()
        )
        session_no = (last[0] + 1) if last else 1

    created = []
    base = payload.model_dump(exclude={"repeat_weeks", "session_no", "starts_at", "ends_at"})
    for week in range(payload.repeat_weeks + 1):
        shift = timedelta(weeks=week)
        lesson = Lesson(
            **base,
            session_no=session_no + week,
            starts_at=to_utc(payload.starts_at) + shift,
            ends_at=to_utc(payload.ends_at) + shift,
        )
        db.add(lesson)
        created.append(lesson)
    db.commit()
    return [lesson_brief(l) for l in created]


class LessonPatch(BaseModel):
    starts_at: Optional[datetime] = None
    ends_at: Optional[datetime] = None
    subject: Optional[str] = None
    title: Optional[str] = None
    session_no: Optional[int] = None
    topics: Optional[str] = None
    materials: Optional[str] = None


class AdminFeedbackOut(FeedbackOut):
    private_memo: Optional[str]
    is_published: bool
    updated_at: Optional[datetime]


class AdminLessonRow(LessonBrief):
    student_id: int
    student_name: str
    feedback_state: Literal["none", "draft", "published"]
    assignment_count: int
    open_assignment_count: int


class AdminLessonDetail(AdminLessonRow):
    topics: Optional[str]
    materials: Optional[str]
    feedback: Optional[AdminFeedbackOut]
    assignments: List[AssignmentOut]


def lesson_row(l: Lesson, names: dict) -> AdminLessonRow:
    fb = l.feedback
    state = "none" if fb is None else ("published" if fb.is_published else "draft")
    return AdminLessonRow(
        **lesson_brief(l).model_dump(),
        student_id=l.student_id,
        student_name=names.get(l.student_id, "알 수 없음"),
        feedback_state=state,
        assignment_count=len(l.assignments),
        open_assignment_count=sum(1 for a in l.assignments if a.status != "done"),
    )


def admin_lesson_detail_out(db: Session, lesson_id: int) -> AdminLessonDetail:
    l = (
        db.query(Lesson)
        .options(
            selectinload(Lesson.feedback),
            selectinload(Lesson.assignments).selectinload(Assignment.submissions),
        )
        .filter(Lesson.id == lesson_id)
        .first()
    )
    if l is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    student = get_student_or_404(db, l.student_id)
    fb = l.feedback
    now = now_utc()
    return AdminLessonDetail(
        **lesson_row(l, {student.id: student.name}).model_dump(),
        topics=l.topics,
        materials=l.materials,
        feedback=None
        if fb is None
        else AdminFeedbackOut(
            understanding=fb.understanding,
            good=fb.good,
            fix=fb.fix,
            wrong_items=[w.strip() for w in (fb.wrong_items or "").split(",") if w.strip()],
            wrong_note=fb.wrong_note,
            next_prep=fb.next_prep,
            private_memo=fb.private_memo,
            is_published=fb.is_published,
            updated_at=aware(fb.updated_at),
        ),
        assignments=[assignment_out(a, now) for a in sorted(l.assignments, key=lambda a: a.due_at)],
    )


@router.get("/admin/lessons", response_model=List[AdminLessonRow])
def admin_lessons(
    student_id: Optional[int] = None,
    days_back: int = Query(60, ge=0, le=365),
    days_ahead: int = Query(35, ge=0, le=365),
    db: Session = Depends(get_db),
):
    now = now_utc()
    q = (
        db.query(Lesson)
        .options(selectinload(Lesson.feedback), selectinload(Lesson.assignments))
        .filter(Lesson.starts_at >= now - timedelta(days=days_back), Lesson.starts_at <= now + timedelta(days=days_ahead))
    )
    if student_id is not None:
        q = q.filter(Lesson.student_id == student_id)
    names = {s.id: s.name for s in db.query(Student).all()}
    return [lesson_row(l, names) for l in q.order_by(Lesson.starts_at).all()]


@router.get("/admin/lessons/{lesson_id}", response_model=AdminLessonDetail)
def admin_lesson_detail(lesson_id: int, db: Session = Depends(get_db)):
    return admin_lesson_detail_out(db, lesson_id)


@router.patch("/admin/lessons/{lesson_id}", response_model=AdminLessonDetail)
def admin_update_lesson(lesson_id: int, payload: LessonPatch, db: Session = Depends(get_db)):
    lesson = db.query(Lesson).filter(Lesson.id == lesson_id).first()
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    data = payload.model_dump(exclude_unset=True)
    if "title" in data and not (data["title"] or "").strip():
        raise HTTPException(status_code=422, detail="수업 제목을 적어 주세요.")
    for key in ("starts_at", "ends_at"):
        if data.get(key) is not None:
            data[key] = to_utc(data[key])
    for k, v in data.items():
        setattr(lesson, k, v)
    if aware(lesson.ends_at) <= aware(lesson.starts_at):
        db.rollback()
        raise HTTPException(status_code=422, detail="끝나는 시간이 시작 시간보다 늦어야 해요.")
    db.commit()
    return admin_lesson_detail_out(db, lesson_id)


@router.delete("/admin/lessons/{lesson_id}", status_code=204)
def admin_delete_lesson(lesson_id: int, db: Session = Depends(get_db)):
    lesson = db.query(Lesson).options(selectinload(Lesson.assignments)).filter(Lesson.id == lesson_id).first()
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    if lesson.assignments:
        raise HTTPException(status_code=409, detail="이 수업에서 낸 과제가 있어서 지울 수 없어요. 과제를 먼저 정리해 주세요.")
    # The calendar event stays (1.0 schedule); only the link to this 수업 기록 goes.
    db.query(models_calendar.LessonEventLink).filter(models_calendar.LessonEventLink.lesson_id == lesson.id).delete()
    # 이 수업 기록에만 딸린 초안·원문 메모·모의고사 연결도 같이 정리해요. 없으면 Postgres 외래 키 때문에
    # 마무리(2.1)·수업 모드(2.2)를 한 번이라도 연 수업은 삭제가 500으로 실패했어요. AI 사용 기록은 남기고 연결만 풀어요.
    # (CLASS 세션·공개 판서는 ON DELETE SET NULL이라 그대로 남아요.)
    from . import models_wrapup
    db.query(models_wrapup.LessonWrapup).filter(models_wrapup.LessonWrapup.lesson_id == lesson.id).delete()
    db.query(models_plus.LessonNote).filter(models_plus.LessonNote.lesson_id == lesson.id).delete()
    db.query(models_plus.LessonMock).filter(models_plus.LessonMock.lesson_id == lesson.id).delete()
    db.query(models_plus.AiRun).filter(models_plus.AiRun.lesson_id == lesson.id).update({models_plus.AiRun.lesson_id: None})
    db.delete(lesson)
    db.commit()
    return Response(status_code=204)


class FeedbackIn(BaseModel):
    understanding: Optional[int] = None
    good: Optional[str] = None
    fix: Optional[str] = None
    wrong_items: List[str] = []
    wrong_note: Optional[str] = None
    next_prep: Optional[str] = None
    private_memo: Optional[str] = None
    is_published: bool = True


@router.put("/admin/lessons/{lesson_id}/feedback", status_code=204)
def admin_save_feedback(lesson_id: int, payload: FeedbackIn, db: Session = Depends(get_db)):
    lesson = db.query(Lesson).filter(Lesson.id == lesson_id).first()
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    if payload.understanding is not None and not 1 <= payload.understanding <= 5:
        raise HTTPException(status_code=422, detail="이해도는 1부터 5까지예요.")
    fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson_id).first()
    data = payload.model_dump()
    data["wrong_items"] = ",".join(w.strip() for w in payload.wrong_items if w.strip())
    if fb is None:
        db.add(LessonFeedback(lesson_id=lesson_id, **data))
    else:
        for k, v in data.items():
            setattr(fb, k, v)
    db.commit()
    return Response(status_code=204)


class ExamIn(BaseModel):
    student_id: int
    title: str
    date: date


@router.post("/admin/exams", status_code=201)
def admin_create_exam(payload: ExamIn, db: Session = Depends(get_db)):
    get_student_or_404(db, payload.student_id)
    exam = Exam(**payload.model_dump())
    db.add(exam)
    db.commit()
    return {"id": exam.id}
