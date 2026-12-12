"""AIMON 2.0 — 학생 관리 (/v2/admin/students...).

Accounts are 1.0's ``math_students`` rows: the phone number is the login id for both 1.0 and 2.0,
stored as digits only. Nothing here changes how existing students log in. Students are never
deleted; 퇴원 ends their sessions and stops new logins, and 재등록 brings them back with every
record (homework, 모의고사, lessons, reports, FIX/PATCH, 교재) still attached.

All routes sit under /v2/admin/, so 1.0's AdminSessionMiddleware guards them.
"""

import logging
import re
from datetime import date, datetime, timezone
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from ..orm import SQLAlchemyError
from ..orm import Session, selectinload

from . import models
from .database import get_db
from .models import Student
from .models_students import STATUS_LABEL, StudentProfile, StudentStatusLog
from .student_auth import normalize_phone

router = APIRouter(prefix="/v2", tags=["v2-students"])
logger = logging.getLogger(__name__)

Status = Literal["active", "paused", "left"]
GRADES = [f"초{i}" for i in range(1, 7)] + [f"중{i}" for i in range(1, 4)] + [f"고{i}" for i in range(1, 4)] + ["N수", "기타"]
NO_GRADE = "미정"  # math_students.grade is NOT NULL in 1.0


# ---------------------------------------------------------------- helpers


def phone_display(phone: Optional[str]) -> str:
    d = normalize_phone(phone or "")
    if len(d) == 11:
        return f"{d[:3]}-{d[3:7]}-{d[7:]}"
    if len(d) == 10:
        return f"{d[:3]}-{d[3:6]}-{d[6:]}" if d.startswith("01") else f"{d[:2]}-{d[2:6]}-{d[6:]}"
    return phone or ""


def clean_phone(raw: Optional[str], label: str, required: bool) -> Optional[str]:
    digits = normalize_phone(raw or "")
    if not digits:
        if required:
            raise HTTPException(status_code=422, detail=f"{label}를 적어 주세요.")
        return None
    if not re.fullmatch(r"0\d{8,10}", digits):
        raise HTTPException(status_code=422, detail=f"{label}를 확인해 주세요. 숫자 9–11자리여야 해요.")
    return digits


def find_by_phone(db: Session, digits: str, exclude_id: Optional[int] = None) -> Optional[Student]:
    """Same matching as 1.0 login: exact, then digits-only (older rows may hold hyphens)."""
    for s in db.query(Student).all():
        if s.id != exclude_id and normalize_phone(s.phone or "") == digits:
            return s
    return None


def duplicate(existing: Student) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "message": f"이미 {existing.name} 학생이 이 전화번호로 등록돼 있어요.",
            "student_id": existing.id,
            "name": existing.name,
        },
    )


def check_grade(grade: Optional[str], current: Optional[str] = None) -> str:
    g = (grade or "").strip()
    if not g:
        return current or NO_GRADE
    if g not in GRADES and g != current:
        raise HTTPException(status_code=422, detail="학년은 초1–고3, N수, 기타 중에서 골라 주세요.")
    return g


def profile_of(db: Session, student_id: int) -> Optional[StudentProfile]:
    return db.query(StudentProfile).filter(StudentProfile.student_id == student_id).first()


def status_of(p: Optional[StudentProfile]) -> str:
    return p.status if p and p.status in STATUS_LABEL else "active"


def revoke_sessions(db: Session, student_id: int) -> int:
    now = datetime.now(timezone.utc)
    rows = (
        db.query(models.StudentSession)
        .filter(models.StudentSession.student_id == student_id, models.StudentSession.revoked_at.is_(None))
        .all()
    )
    for r in rows:
        r.revoked_at = now
    return len(rows)


def is_login_blocked(db: Session, student: Student) -> bool:
    """Only students the teacher marked 퇴원 in 2.0. Everyone else logs in exactly as before.

    Runs inside a savepoint: if migration 038 has not been applied yet (no profile table), login
    must keep working, so the check quietly passes instead of breaking every student login.
    """
    try:
        with db.begin_nested():
            return status_of(profile_of(db, student.id)) == "left"
    except SQLAlchemyError as exc:
        logger.warning("student status check skipped (run migrations/038?): %s", type(exc).__name__)
        return False


# ---------------------------------------------------------------- schemas


class StudentRow(BaseModel):
    id: int
    name: str
    phone: str
    phone_display: str
    grade: str
    school: Optional[str]
    status: str
    status_label: str
    parent_phone: Optional[str]
    parent_phone_display: Optional[str]
    started_on: Optional[date]
    created_at: Optional[datetime]


def row(s: Student, p: Optional[StudentProfile]) -> StudentRow:
    st = status_of(p)
    return StudentRow(
        id=s.id,
        name=s.name,
        phone=s.phone,
        phone_display=phone_display(s.phone),
        grade=s.grade,
        school=p.school if p else None,
        status=st,
        status_label=STATUS_LABEL[st],
        parent_phone=p.parent_phone if p else None,
        parent_phone_display=phone_display(p.parent_phone) if p and p.parent_phone else None,
        started_on=p.started_on if p else None,
        created_at=s.created_at,
    )


class Counts(BaseModel):
    total: int
    active: int
    paused: int
    left: int


class StudentList(BaseModel):
    counts: Counts
    grades: List[str]  # grades in use, for the filter
    students: List[StudentRow]


class StatusLogOut(BaseModel):
    from_status: Optional[str]
    to_status: str
    note: Optional[str]
    actor: Optional[str]
    created_at: datetime


class StudentDetail(StudentRow):
    memo: Optional[str]
    status_changed_at: Optional[datetime]
    status_logs: List[StatusLogOut]


def detail(db: Session, s: Student) -> StudentDetail:
    p = profile_of(db, s.id)
    logs = db.query(StudentStatusLog).filter(StudentStatusLog.student_id == s.id).order_by(StudentStatusLog.id.desc()).all()
    return StudentDetail(
        **row(s, p).model_dump(),
        memo=p.memo if p else None,
        status_changed_at=p.status_changed_at if p else None,
        status_logs=[
            StatusLogOut(from_status=l.from_status, to_status=l.to_status, note=l.note, actor=l.actor, created_at=l.created_at)
            for l in logs
        ],
    )


def get_student(db: Session, student_id: int) -> Student:
    s = db.query(Student).filter(Student.id == student_id).first()
    if s is None:
        raise HTTPException(status_code=404, detail="학생을 찾을 수 없어요.")
    return s


# ---------------------------------------------------------------- list


@router.get("/admin/students", response_model=StudentList)
def admin_list(
    q: Optional[str] = None,
    status: Optional[str] = Query(None, description="active,paused,left (comma separated)"),
    grade: Optional[str] = None,
    db: Session = Depends(get_db),
):
    students = db.query(Student).order_by(Student.name, Student.id).all()
    profiles = {p.student_id: p for p in db.query(StudentProfile).all()}
    rows = [row(s, profiles.get(s.id)) for s in students]
    counts = Counts(
        total=len(rows),
        active=sum(1 for r in rows if r.status == "active"),
        paused=sum(1 for r in rows if r.status == "paused"),
        left=sum(1 for r in rows if r.status == "left"),
    )
    grades = sorted({r.grade for r in rows}, key=lambda g: (GRADES.index(g) if g in GRADES else 99, g))
    if status:
        wanted = {x.strip() for x in status.split(",") if x.strip()}
        rows = [r for r in rows if r.status in wanted]
    if grade:
        rows = [r for r in rows if r.grade == grade]
    if q and q.strip():
        text = q.strip()
        digits = normalize_phone(text)
        rows = [
            r
            for r in rows
            if text in r.name
            or (r.school and text in r.school)
            or (len(digits) >= 3 and (digits in normalize_phone(r.phone) or (r.parent_phone and digits in r.parent_phone)))
        ]
    return StudentList(counts=counts, grades=grades, students=rows)


class PhoneCheck(BaseModel):
    ok: bool
    phone: Optional[str]
    existing_id: Optional[int] = None
    existing_name: Optional[str] = None


@router.get("/admin/students/phone-check", response_model=PhoneCheck)
def admin_phone_check(phone: str, exclude_id: Optional[int] = None, db: Session = Depends(get_db)):
    """Lets the form warn about a duplicate before saving."""
    digits = normalize_phone(phone)
    if not digits:
        return PhoneCheck(ok=False, phone=None)
    hit = find_by_phone(db, digits, exclude_id)
    return PhoneCheck(ok=hit is None, phone=digits, existing_id=hit.id if hit else None, existing_name=hit.name if hit else None)


# ---------------------------------------------------------------- create / edit


class StudentIn(BaseModel):
    name: str
    phone: str
    school: Optional[str] = None
    grade: Optional[str] = None
    parent_phone: Optional[str] = None
    started_on: Optional[date] = None
    memo: Optional[str] = None


@router.post("/admin/students", response_model=StudentDetail, status_code=201)
def admin_create(payload: StudentIn, db: Session = Depends(get_db)):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="학생 이름을 적어 주세요.")
    phone = clean_phone(payload.phone, "학생 전화번호", required=True)
    existing = find_by_phone(db, phone)
    if existing is not None:
        raise duplicate(existing)
    parent = clean_phone(payload.parent_phone, "학부모 전화번호", required=False)
    s = Student(name=name[:100], phone=phone, grade=check_grade(payload.grade))
    db.add(s)
    db.flush()
    db.add(
        StudentProfile(
            student_id=s.id,
            school=(payload.school or "").strip()[:60] or None,
            parent_phone=parent,
            started_on=payload.started_on,
            memo=(payload.memo or "").strip() or None,
            status="active",
            status_changed_at=datetime.now(timezone.utc),
        )
    )
    db.add(StudentStatusLog(student_id=s.id, from_status=None, to_status="active", note="신규 등록"))
    db.commit()
    return detail(db, s)


@router.get("/admin/students/{student_id}", response_model=StudentDetail)
def admin_get(student_id: int, db: Session = Depends(get_db)):
    return detail(db, get_student(db, student_id))


class StudentPatch(BaseModel):
    name: Optional[str] = None
    phone: Optional[str] = None
    school: Optional[str] = None
    grade: Optional[str] = None
    parent_phone: Optional[str] = None
    started_on: Optional[date] = None
    memo: Optional[str] = None


@router.patch("/admin/students/{student_id}", response_model=StudentDetail)
def admin_update(student_id: int, payload: StudentPatch, db: Session = Depends(get_db)):
    s = get_student(db, student_id)
    data = payload.model_dump(exclude_unset=True)
    if "name" in data:
        name = (data["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail="학생 이름을 적어 주세요.")
        s.name = name[:100]
    if "phone" in data:
        phone = clean_phone(data["phone"], "학생 전화번호", required=True)
        if phone != normalize_phone(s.phone or ""):
            existing = find_by_phone(db, phone, exclude_id=s.id)
            if existing is not None:
                raise duplicate(existing)
            # The new number is the login id from now on; signed-in devices stay signed in.
            s.phone = phone
    if "grade" in data:
        s.grade = check_grade(data["grade"], current=s.grade)
    p = profile_of(db, s.id)
    if p is None:
        p = StudentProfile(student_id=s.id, status="active")
        db.add(p)
    if "school" in data:
        p.school = (data["school"] or "").strip()[:60] or None
    if "parent_phone" in data:
        p.parent_phone = clean_phone(data["parent_phone"], "학부모 전화번호", required=False)
    if "started_on" in data:
        p.started_on = data["started_on"]
    if "memo" in data:
        p.memo = (data["memo"] or "").strip() or None
    db.commit()
    return detail(db, s)


class StatusIn(BaseModel):
    status: Status
    note: Optional[str] = None
    actor: Optional[str] = None


@router.post("/admin/students/{student_id}/status", response_model=StudentDetail)
def admin_set_status(student_id: int, payload: StatusIn, db: Session = Depends(get_db)):
    """재원 / 휴원 / 퇴원. 퇴원 signs the student out everywhere and blocks new logins; nothing is deleted."""
    s = get_student(db, student_id)
    p = profile_of(db, s.id)
    if p is None:
        p = StudentProfile(student_id=s.id, status="active")
        db.add(p)
        db.flush()
    before = status_of(p)
    if before == payload.status:
        return detail(db, s)
    p.status = payload.status
    p.status_changed_at = datetime.now(timezone.utc)
    note = (payload.note or "").strip()[:200] or ("재등록" if before == "left" and payload.status == "active" else None)
    db.add(StudentStatusLog(student_id=s.id, from_status=before, to_status=payload.status, note=note, actor=(payload.actor or "")[:100] or None))
    if payload.status == "left":
        revoke_sessions(db, s.id)
    db.commit()
    return detail(db, s)


# ---------------------------------------------------------------- overview for the detail page


class OverviewOut(BaseModel):
    lessons_total: int
    last_lesson: Optional[Dict[str, object]]
    next_lesson: Optional[Dict[str, object]]
    feedback_missing: int
    assignments: Dict[str, int]  # pending | late | review | resubmit | done
    open_assignments: List[Dict[str, object]]
    mocks: List[Dict[str, object]]
    exams: List[Dict[str, object]]
    fixpatch: List[Dict[str, object]]
    textbooks: List[Dict[str, object]]
    reports_total: int
    reports_published: int
    last_report: Optional[Dict[str, object]]
    parent_link: bool


@router.get("/admin/students/{student_id}/overview", response_model=OverviewOut)
def admin_overview(student_id: int, db: Session = Depends(get_db)):
    """A short look at every area; the detail page links each one to its existing 2.0 screen."""
    from .models_mock import MockTask
    from .models_plus import FixPatch
    from .models_v2 import Assignment, Lesson, ParentLink, Report
    from .v2 import ASSIGNMENT_LOADS, aware, lesson_brief, now_utc, ui_status
    from .v2_dday import exam_out, today_kst
    from .models_v2 import Exam
    from .v2_mock import admin_row
    from .v2_ai import student_attempts
    from .v2_textbooks import student_textbooks

    s = get_student(db, student_id)
    now = now_utc()

    lessons = db.query(Lesson).options(selectinload(Lesson.feedback)).filter(Lesson.student_id == s.id).order_by(Lesson.starts_at).all()
    past = [l for l in lessons if aware(l.starts_at) <= now]
    future = [l for l in lessons if aware(l.starts_at) > now]

    assignments = db.query(Assignment).options(*ASSIGNMENT_LOADS).filter(Assignment.student_id == s.id).all()
    counts = {"pending": 0, "late": 0, "review": 0, "resubmit": 0, "done": 0}
    open_rows = []
    for a in assignments:
        st = ui_status(a, now)
        counts[st] += 1
        if st != "done":
            open_rows.append({"id": a.id, "title": a.title, "status": st, "due_at": aware(a.due_at)})
    open_rows.sort(key=lambda r: r["due_at"])

    attempts = student_attempts(db, s.id)
    tasks = {
        t.assignment_id: t
        for t in db.query(MockTask).filter(MockTask.assignment_id.in_([a.assignment_id for a in attempts if a.assignment_id])).all()
    }
    mocks = [admin_row(a, tasks.get(a.assignment_id), {s.id: s.name}).model_dump() for a in attempts[:5]]

    today = today_kst()
    exams = [exam_out(e, today) for e in db.query(Exam).filter(Exam.student_id == s.id).order_by(Exam.date).all()]
    exams = [e.model_dump() for e in exams if e.phase != "over"][:4]

    fps = db.query(FixPatch).filter(FixPatch.student_id == s.id).order_by(FixPatch.id.desc()).limit(6).all()
    by_id = {a.id: a for a in assignments}
    fixpatch = [
        {"assignment_id": f.assignment_id, "title": by_id[f.assignment_id].title, "status": ui_status(by_id[f.assignment_id], now)}
        for f in fps
        if f.assignment_id in by_id
    ]

    books = [
        {"title": b.textbook.title, "role": b.role, "is_active": b.is_active, "next_page": b.next_page, "homework_count": b.homework_count}
        for b in student_textbooks(db, s.id, active_only=True)
    ]

    reports = db.query(Report).filter(Report.student_id == s.id).order_by(Report.period_end.desc()).all()
    link = db.query(ParentLink).filter(ParentLink.student_id == s.id, ParentLink.is_active.is_(True)).first()
    return OverviewOut(
        lessons_total=len(lessons),
        last_lesson=lesson_brief(past[-1]).model_dump() if past else None,
        next_lesson=lesson_brief(future[0]).model_dump() if future else None,
        feedback_missing=sum(1 for l in past if l.feedback is None),
        assignments=counts,
        open_assignments=open_rows[:5],
        mocks=mocks,
        exams=exams,
        fixpatch=fixpatch,
        textbooks=books,
        reports_total=len(reports),
        reports_published=sum(1 for r in reports if r.is_published),
        last_report={"id": reports[0].id, "title": reports[0].title, "is_published": reports[0].is_published} if reports else None,
        parent_link=link is not None,
    )
