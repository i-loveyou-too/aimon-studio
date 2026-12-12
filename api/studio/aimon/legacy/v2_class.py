"""AIMON 2.2 — CLASS (수업 모드): 수업 준비부터 수업 후 복습까지, 화면 공유 중에도 안전하게.

Two doors only:
- ``POST /v2/admin/class-sessions``        (캘린더·학생 상세·수업 기록에서 "수업 시작") → session id
- ``/v2/class/{session_id}/...``           everything the CLASS tab does. Every request is
                                           (1) a signed-in teacher (require_admin) and
                                           (2) scoped to the ONE student of that session, decided on the
                                           server. No endpoint here takes a student id from the client.
- ``/v2/students/{id}/class-boards...``    the student's own published 판서 (StudentSessionMiddleware).

Never sent from here: private memo (비공개 메모), phone numbers, parent data, other students, fees.
Response models are separate from the admin ones so those fields cannot leak by accident.

Re-used, not duplicated: 수업 기록 (Lesson), 리포트 (LessonFeedback + LessonWrapup draft), 과제 제출본,
과제 자료, 모의고사 파일, FIX/PATCH, 캘린더 (v2_calendar.materialize / lesson_for).
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from pydantic import BaseModel, Field
from ..orm import or_
from ..orm import IntegrityError
from ..orm import Session

from . import admin_auth
from .database import get_db
from .models import Student
from .models_calendar import AssignmentMaterial
from .models_class import (
    ClassBoard,
    ClassBoardPage,
    ClassBoardVersion,
    ClassFile,
    ClassMaterial,
    ClassSession,
    ClassUnresolved,
)
from .models_mock import MockAttempt, MockExam, MockFile, MockTask
from .models_plus import FixPatch
from .models_v2 import Assignment, Lesson, LessonFeedback, Submission
from .models_wrapup import LessonWrapup
from .v2 import aware, current_v2_student, kst_date, now_utc, submission_is_new

router = APIRouter(prefix="/v2", tags=["v2-class"])

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_INK_BYTES = 2 * 1024 * 1024  # one page of 필기 (vector JSON). A dense page is ~50KB.
SOURCE_KINDS = ("submission", "assignment_material", "mock_file", "class_file", "board")
STATUSES = ("planned", "in_progress", "done", "unresolved")


def require_admin(request: Request, db: Session = Depends(get_db)):
    return admin_auth.get_current_admin_from_cookie(db, request)


def jload(v: Optional[str], default):
    try:
        return json.loads(v) if v else default
    except ValueError:
        return default


def jdump(v) -> str:
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def first_name(name: str) -> str:
    """화면 공유용: 성을 빼고 이름만 (세 글자 한국 이름 기준). 다른 형식은 그대로."""
    n = (name or "").strip()
    return n[1:] if len(n) == 3 and all("가" <= ch <= "힣" for ch in n) else n


def is_image(ctype: str) -> bool:
    return (ctype or "").lower().startswith("image/")


# ---------------------------------------------------------------- scope


class Scope:
    def __init__(self, session: ClassSession, lesson: Optional[Lesson]):
        self.session = session
        self.lesson = lesson
        self.student_id = session.student_id


def class_scope(session_id: int, db: Session = Depends(get_db), _admin=Depends(require_admin)) -> Scope:
    s = db.query(ClassSession).filter(ClassSession.id == session_id).first()
    if s is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    lesson = db.query(Lesson).filter(Lesson.id == s.lesson_id).first() if s.lesson_id else None
    return Scope(s, lesson)


def writable(scope: Scope) -> None:
    if scope.session.status == "wrapped":
        raise HTTPException(status_code=409, detail="마무리까지 끝난 수업이에요. 새 수업에서 이어서 써 주세요.")


# ---------------------------------------------------------------- output models (CLASS only)


class MaterialOut(BaseModel):
    id: int
    source_kind: str
    source_id: int
    board_id: Optional[int]
    title: str
    group: str
    content_type: str
    position: int
    status: str
    carried: bool
    has_ink: bool
    has_base: bool  # False = 백지 판서 (원본 없음)


class LessonBit(BaseModel):
    id: int
    title: str
    subject: str
    date: str
    starts_at: Optional[datetime]
    ends_at: Optional[datetime]


class SessionOut(BaseModel):
    id: int
    status: str
    student_name: str  # 이름만 (성 제외)
    lesson: Optional[LessonBit]
    started_at: datetime
    ended_at: Optional[datetime]
    paused_seconds: int
    paused_at: Optional[datetime]
    server_now: datetime
    last_state: Dict[str, Any]
    materials: List[MaterialOut]
    open_unresolved: int


class CandidateOut(BaseModel):
    source_kind: str
    source_id: int
    title: str
    subtitle: str
    group: str  # homework | mock | fixpatch | previous | board | upload
    content_type: str
    size: int
    created_at: Optional[datetime]
    picked: bool
    assignment_id: Optional[int] = None
    exam_id: Optional[int] = None
    attempt_id: Optional[int] = None
    submitted_by: Optional[str] = None
    review_state: Optional[str] = None


class PageOut(BaseModel):
    key: str
    ink: Dict[str, Any]
    rev: int


class BoardOut(BaseModel):
    id: int
    title: str
    base_file_id: Optional[int]
    base_content_type: Optional[str]
    layout: List[Dict[str, Any]]
    rev: int
    pages: List[PageOut]
    published_versions: int


class UnresolvedOut(BaseModel):
    id: int
    board_id: int
    board_title: str
    page_key: str
    page_label: str
    question_no: Optional[str]
    memo: Optional[str]
    view: Dict[str, Any]
    resolved: bool
    resolved_at: Optional[datetime]
    opened_this_session: bool
    created_at: datetime


# ---------------------------------------------------------------- start (admin door)


class StartIn(BaseModel):
    lesson_id: Optional[int] = None
    calendar_key: Optional[str] = None  # 캘린더 항목 key (e12 | s3-2026-12-03 | l40)
    student_id: Optional[int] = None  # 학생 상세: 오늘 수업


class StartOut(BaseModel):
    session_id: int
    lesson_id: int
    resumed: bool


def lesson_from_calendar(db: Session, key: str) -> Lesson:
    from . import v2_calendar as cal
    e = cal.materialize(db, key)
    if e.status in ("cancelled", "rescheduled"):
        raise HTTPException(status_code=409, detail="취소되거나 옮겨진 수업이에요.")
    return cal.lesson_for(db, e, create=True)


def todays_lesson(db: Session, student_id: int) -> Lesson:
    """학생 상세의 "수업 시작": 오늘 캘린더 수업(지금과 가장 가까운 것) → 2.0 수업 기록."""
    from . import v2_calendar as cal
    now = now_utc()
    today = kst_date(now)
    occ = [o for o in cal.expand(db, today, today, [student_id]) if cal.live(o)]
    if occ:
        def dist(o):
            return abs((cal.utc_at(o.date, o.start) - now).total_seconds())

        o = min(occ, key=dist)
        if o.source == "lesson" and o.lesson_id:
            lesson = db.query(Lesson).filter(Lesson.id == o.lesson_id).first()
            if lesson:
                return lesson
        return lesson_from_calendar(db, o.key)
    start = datetime.combine(today, datetime.min.time()).replace(tzinfo=timezone(timedelta(hours=9))).astimezone(timezone.utc)
    lesson = (db.query(Lesson).filter(Lesson.student_id == student_id, Lesson.starts_at >= start,
                                      Lesson.starts_at < start + timedelta(days=1))
              .order_by(Lesson.starts_at).first())
    if lesson is None:
        raise HTTPException(status_code=409, detail="오늘 잡힌 수업이 없어요. 캘린더에서 수업을 먼저 등록하거나 수업을 눌러 시작해 주세요.")
    return lesson


@router.post("/admin/class-sessions", response_model=StartOut)
def start_session(payload: StartIn, db: Session = Depends(get_db), _admin=Depends(require_admin)):
    if payload.lesson_id:
        lesson = db.query(Lesson).filter(Lesson.id == payload.lesson_id).first()
        if lesson is None:
            raise HTTPException(status_code=404, detail="수업 기록을 찾을 수 없어요.")
    elif payload.calendar_key:
        lesson = lesson_from_calendar(db, payload.calendar_key)
    elif payload.student_id:
        lesson = todays_lesson(db, payload.student_id)
    else:
        raise HTTPException(status_code=422, detail="어느 수업인지 알려 주세요.")
    live = (db.query(ClassSession).filter(ClassSession.lesson_id == lesson.id, ClassSession.status.in_(("live", "ended")))
            .order_by(ClassSession.id.desc()).first())
    if live is not None:
        if live.status == "ended":  # 마무리 전에 다시 열면 같은 수업을 이어서
            live.status = "live"
            live.ended_at = None
        db.commit()
        return StartOut(session_id=live.id, lesson_id=lesson.id, resumed=True)
    s = ClassSession(lesson_id=lesson.id, student_id=lesson.student_id, status="live", started_at=now_utc(), paused_seconds=0)
    db.add(s)
    db.flush()
    carry_over(db, s)
    db.commit()
    return StartOut(session_id=s.id, lesson_id=lesson.id, resumed=False)


def carry_over(db: Session, s: ClassSession) -> None:
    """지난 수업에서 끝내지 못한 자료와 미해결이 있는 판서를 오늘 자료에 넣어요."""
    prev = (db.query(ClassSession).filter(ClassSession.student_id == s.student_id, ClassSession.id != s.id)
            .order_by(ClassSession.started_at.desc(), ClassSession.id.desc()).first())
    pos = 0
    seen = set()
    if prev is not None:
        for m in (db.query(ClassMaterial).filter(ClassMaterial.session_id == prev.id)
                  .order_by(ClassMaterial.position, ClassMaterial.id).all()):
            if m.status == "done":
                continue
            kind, sid = ("board", m.board_id) if m.board_id else (m.source_kind, m.source_id)
            if (kind, sid) in seen:
                continue
            seen.add((kind, sid))
            db.add(ClassMaterial(session_id=s.id, student_id=s.student_id, source_kind=kind, source_id=sid,
                                 board_id=m.board_id, title=m.title, position=pos,
                                 status="unresolved" if m.status == "unresolved" else "planned", carried_from=m.id))
            pos += 1
    open_boards = {u.board_id for u in db.query(ClassUnresolved).filter(
        ClassUnresolved.student_id == s.student_id, ClassUnresolved.resolved_at.is_(None)).all()}
    for bid in sorted(open_boards):
        if ("board", bid) in seen:
            continue
        b = db.query(ClassBoard).filter(ClassBoard.id == bid).first()
        if b is None:
            continue
        seen.add(("board", bid))
        db.add(ClassMaterial(session_id=s.id, student_id=s.student_id, source_kind="board", source_id=bid, board_id=bid,
                             title=b.title, position=pos, status="unresolved", carried_from=None))
        pos += 1
    db.flush()


# ---------------------------------------------------------------- source files (ownership)


class Source:
    def __init__(self, kind: str, sid: int, title: str, ctype: str, size: int, created_at, loader, group: str, subtitle: str = "", *, assignment_id=None, exam_id=None, attempt_id=None, submitted_by=None, review_state=None):
        self.kind, self.id, self.title, self.ctype, self.size = kind, sid, title, ctype, size
        self.created_at, self.loader, self.group, self.subtitle = created_at, loader, group, subtitle
        self.assignment_id, self.exam_id, self.attempt_id = assignment_id, exam_id, attempt_id
        self.submitted_by, self.review_state = submitted_by, review_state


def _assignment_live(a: Optional[Assignment]) -> bool:
    return a is not None and a.deleted_at is None and a.cancelled_at is None


def resolve_source(db: Session, student_id: int, kind: str, sid: int) -> Source:
    """Only this student's files. Anything else is 404, never 403 (no hint that it exists)."""
    missing = HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    if kind == "submission":
        sub = db.query(Submission).filter(Submission.id == sid).first()
        a = db.query(Assignment).filter(Assignment.id == sub.assignment_id).first() if sub else None
        if sub is None or a is None or a.student_id != student_id or a.deleted_at is not None:
            raise missing
        is_fix = db.query(FixPatch.id).filter(FixPatch.assignment_id == a.id, FixPatch.student_id == student_id).first() is not None
        return Source(kind, sid, f"{a.title} · {sub.file_name}", sub.content_type, sub.size, sub.created_at,
                      lambda: db.query(Submission.data).filter(Submission.id == sid).scalar(), "fixpatch" if is_fix else "homework", a.title,
                      assignment_id=a.id, submitted_by=sub.submitted_by, review_state="waiting" if submission_is_new(sub, a, include_teacher=True) else "checked")
    if kind == "assignment_material":
        m = db.query(AssignmentMaterial).filter(AssignmentMaterial.id == sid).first()
        a = db.query(Assignment).filter(Assignment.id == m.assignment_id).first() if m else None
        if m is None or a is None or a.student_id != student_id or a.deleted_at is not None:
            raise missing
        return Source(kind, sid, f"{a.title} · {m.file_name}", m.content_type, m.size, m.created_at,
                      lambda: db.query(AssignmentMaterial.data).filter(AssignmentMaterial.id == sid).scalar(), "reference", a.title,
                      assignment_id=a.id)
    if kind == "mock_file":
        f = db.query(MockFile).filter(MockFile.id == sid).first()
        if f is None:
            raise missing
        if f.attempt_id is not None:
            att = db.query(MockAttempt).filter(MockAttempt.id == f.attempt_id).first()
            if att is None or att.student_id != student_id:
                raise missing
            exam = db.query(MockExam).filter(MockExam.id == att.exam_id).first()
        else:
            exam = db.query(MockExam).filter(MockExam.id == f.exam_id).first()
            if exam is None or f.purpose not in ("paper", "solution") or (exam.owner_student_id is not None and exam.owner_student_id != student_id):
                raise missing
            if not db.query(MockAttempt.id).filter(MockAttempt.exam_id == exam.id, MockAttempt.student_id == student_id).first():
                raise missing  # 이 학생이 받은 시험지만
        label = {"paper": "시험지", "solution": "해설지", "result": "학생 풀이", "note": "오답노트"}.get(f.purpose, f.purpose)
        etitle = exam.title if exam else "모의고사"
        return Source(kind, sid, f"{etitle} · {label}", f.content_type, f.size, f.created_at,
                      lambda: db.query(MockFile.data).filter(MockFile.id == sid).scalar(), "mock" if f.attempt_id else "reference", f"{etitle} · {f.file_name}",
                      assignment_id=att.assignment_id if f.attempt_id and att else None, exam_id=exam.id if exam else f.exam_id,
                      attempt_id=f.attempt_id, submitted_by=f.submitted_by if f.attempt_id else None,
                      review_state=("checked" if att and att.status == "confirmed" else "waiting") if f.attempt_id else None)
    if kind == "class_file":
        cf = db.query(ClassFile).filter(ClassFile.id == sid, ClassFile.student_id == student_id).first()
        if cf is None:
            raise missing
        return Source(kind, sid, cf.file_name, cf.content_type, cf.size, cf.created_at,
                      lambda: db.query(ClassFile.data).filter(ClassFile.id == sid).scalar(), "upload")
    raise missing


def file_response(data: bytes, ctype: str, name: str, download: bool = False) -> Response:
    disp = "attachment" if download else "inline"
    return Response(content=data, media_type=ctype, headers={
        "Content-Disposition": f"{disp}; filename*=UTF-8''{quote(name)}",
        "Cache-Control": "private, max-age=3600",
    })


# ---------------------------------------------------------------- session read


def material_out(db: Session, m: ClassMaterial) -> MaterialOut:
    ctype = "application/pdf"
    group = "board"
    has_ink = False
    has_base = True
    if m.board_id:
        b = db.query(ClassBoard).filter(ClassBoard.id == m.board_id).first()
        has_base = bool(b is not None and b.base_file_id)
        if b is not None and b.base_file_id:
            ctype = db.query(ClassFile.content_type).filter(ClassFile.id == b.base_file_id).scalar() or ctype
        has_ink = db.query(ClassBoardPage.id).filter(ClassBoardPage.board_id == m.board_id).first() is not None
    if m.source_kind != "board":
        try:
            src = resolve_source(db, m.student_id, m.source_kind, m.source_id)
            ctype = src.ctype if not m.board_id else ctype
            group = src.group
        except HTTPException:
            group = "missing"  # 원본이 지워졌어요 (판서가 있으면 고정본으로 계속 열림)
    if m.board_id and m.source_kind == "board":
        group = "board"
    return MaterialOut(id=m.id, source_kind=m.source_kind, source_id=m.source_id, board_id=m.board_id, title=m.title,
                       group=group, content_type=ctype, position=m.position, status=m.status,
                       carried=m.carried_from is not None or (m.source_kind == "board" and m.status == "unresolved"),
                       has_ink=has_ink, has_base=has_base)


def lesson_bit(lesson: Optional[Lesson]) -> Optional[LessonBit]:
    if lesson is None:
        return None
    d = kst_date(lesson.starts_at)
    return LessonBit(id=lesson.id, title=lesson.title, subject=lesson.subject,
                     date=f"{d.month}/{d.day}({'월화수목금토일'[d.weekday()]})",
                     starts_at=aware(lesson.starts_at), ends_at=aware(lesson.ends_at))


def materials_of(db: Session, session_id: int) -> List[ClassMaterial]:
    return (db.query(ClassMaterial).filter(ClassMaterial.session_id == session_id)
            .order_by(ClassMaterial.position, ClassMaterial.id).all())


def session_out(db: Session, scope: Scope) -> SessionOut:
    s = scope.session
    st = db.query(Student.name).filter(Student.id == s.student_id).scalar() or ""
    return SessionOut(
        id=s.id, status=s.status, student_name=first_name(st), lesson=lesson_bit(scope.lesson),
        started_at=aware(s.started_at), ended_at=aware(s.ended_at), paused_seconds=s.paused_seconds or 0,
        paused_at=aware(s.paused_at), server_now=now_utc(), last_state=jload(s.last_state, {}),
        materials=[material_out(db, m) for m in materials_of(db, s.id)],
        open_unresolved=db.query(ClassUnresolved).filter(ClassUnresolved.student_id == s.student_id,
                                                         ClassUnresolved.resolved_at.is_(None)).count(),
    )


@router.get("/class/{session_id}", response_model=SessionOut)
def get_session(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    return session_out(db, scope)


# ---------------------------------------------------------------- timer / end / last position


@router.post("/class/{session_id}/pause", response_model=SessionOut)
def pause(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    writable(scope)
    if scope.session.paused_at is None and scope.session.status == "live":
        scope.session.paused_at = now_utc()
        db.commit()
    return session_out(db, scope)


def _resume(s: ClassSession) -> None:
    if s.paused_at is not None:
        s.paused_seconds = (s.paused_seconds or 0) + int((now_utc() - aware(s.paused_at)).total_seconds())
        s.paused_at = None


@router.post("/class/{session_id}/resume", response_model=SessionOut)
def resume(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    writable(scope)
    _resume(scope.session)
    if scope.session.status == "ended":
        scope.session.status = "live"
        scope.session.ended_at = None
    db.commit()
    return session_out(db, scope)


@router.post("/class/{session_id}/end", response_model=SessionOut)
def end(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """종료해도 관리자 화면으로 가지 않아요. 같은 탭에 종료 화면 → 마무리."""
    s = scope.session
    if s.status == "live":
        _resume(s)
        s.status = "ended"
        s.ended_at = now_utc()
        db.commit()
    return session_out(db, scope)


class StateIn(BaseModel):
    state: Dict[str, Any]


@router.put("/class/{session_id}/state", status_code=204)
def save_state(payload: StateIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    keep = {k: payload.state[k] for k in ("material_id", "board_id", "page_key", "zoom", "scroll_ratio", "fit") if k in payload.state}
    scope.session.last_state = jdump(keep)[:2000]
    db.commit()
    return Response(status_code=204)


def duration_seconds(s: ClassSession) -> int:
    end_at = aware(s.ended_at) or now_utc()
    paused = s.paused_seconds or 0
    if s.paused_at is not None:
        paused += int((end_at - aware(s.paused_at)).total_seconds())
    return max(0, int((end_at - aware(s.started_at)).total_seconds()) - paused)


# ---------------------------------------------------------------- 자료 수집 · 선택


def collect(db: Session, scope: Scope) -> List[Source]:
    sid = scope.student_id
    out: List[Source] = []

    # 학생 제출 이력: 이전 수업 이후만 보이면 오래된 오답을 다시 열 수 없으므로 전체를 검색 가능하게 둔다.
    rows = (db.query(Submission, Assignment).join(Assignment, Assignment.id == Submission.assignment_id)
            .filter(Assignment.student_id == sid, Assignment.deleted_at.is_(None), Assignment.cancelled_at.is_(None))
            .order_by(Submission.created_at.desc()).all())
    fix_assignment_ids = {row[0] for row in db.query(FixPatch.assignment_id).filter(FixPatch.student_id == sid).all()}
    for sub, a in rows:
        is_fix = a.id in fix_assignment_ids
        label = f"{a.title} · {'선생님 대리 등록 · ' if sub.submitted_by == 'teacher' else ''}{sub.file_name}"
        out.append(Source("submission", sub.id, label, sub.content_type, sub.size, sub.submitted_at or sub.created_at,
                          None, "fixpatch" if is_fix else "homework", a.title, assignment_id=a.id,
                          submitted_by=sub.submitted_by, review_state="waiting" if submission_is_new(sub, a, include_teacher=True) else "checked"))

    # 모의고사: 최근 응시 (학생 풀이·오답노트) + 그 시험지·해설지
    attempts = (db.query(MockAttempt).filter(MockAttempt.student_id == sid)
                .order_by(MockAttempt.id.desc()).all())
    for att in attempts:
        exam = db.query(MockExam).filter(MockExam.id == att.exam_id).first()
        if exam is None:
            continue
        files = (db.query(MockFile).filter(or_(MockFile.attempt_id == att.id,
                    (MockFile.exam_id == exam.id) & MockFile.attempt_id.is_(None) & MockFile.purpose.in_(("paper", "solution"))))
                 .order_by(MockFile.id).all())
        for f in files:
            label = {"paper": "시험지", "solution": "해설지", "result": "학생 풀이", "note": "오답노트"}.get(f.purpose, f.purpose)
            out.append(Source("mock_file", f.id, f"{exam.title} · {label}{' · 선생님 대리 등록' if f.submitted_by == 'teacher' else ''}", f.content_type, f.size, f.submitted_at or f.created_at, None, "mock" if f.attempt_id else "reference",
                              f.file_name, assignment_id=att.assignment_id if f.attempt_id else None, exam_id=exam.id,
                              attempt_id=f.attempt_id, submitted_by=f.submitted_by if f.attempt_id else None,
                              review_state=("checked" if att.status == "confirmed" else "waiting") if f.attempt_id else None))

    # 과제의 깨끗한 배정 원본은 제출본과 별도 관계로 유지하고, 프런트에서 그 과제의 더보기로만 노출한다.
    originals = (db.query(AssignmentMaterial, Assignment)
                 .join(Assignment, Assignment.id == AssignmentMaterial.assignment_id)
                 .filter(Assignment.student_id == sid, Assignment.deleted_at.is_(None), Assignment.cancelled_at.is_(None))
                 .order_by(Assignment.created_at.desc(), AssignmentMaterial.id).limit(300).all())
    for material, assignment in originals:
        out.append(Source("assignment_material", material.id, f"{assignment.title} · {material.file_name}", material.content_type,
                          material.size, material.created_at, None, "reference", assignment.title,
                          assignment_id=assignment.id))

    # 지난 판서: 이 학생의 판서 문서 (최근 순)
    for b in (db.query(ClassBoard).filter(ClassBoard.student_id == sid).order_by(ClassBoard.updated_at.desc()).limit(15).all()):
        ctype = "application/pdf"
        if b.base_file_id:
            ctype = db.query(ClassFile.content_type).filter(ClassFile.id == b.base_file_id).scalar() or ctype
        open_u = db.query(ClassUnresolved).filter(ClassUnresolved.board_id == b.id, ClassUnresolved.resolved_at.is_(None)).count()
        out.append(Source("board", b.id, b.title, ctype, 0, b.updated_at, None, "previous",
                          f"미해결 {open_u}개" if open_u else ("백지 판서" if not b.base_file_id else "지난 판서")))

    # 수업 중 올린 파일
    for cf in (db.query(ClassFile).filter(ClassFile.student_id == sid, ClassFile.origin.in_(("upload", "images_pdf")))
               .order_by(ClassFile.id.desc()).limit(20).all()):
        out.append(Source("class_file", cf.id, cf.file_name, cf.content_type, cf.size, cf.created_at, None, "upload",
                          "사진 PDF" if cf.origin == "images_pdf" else "직접 올림"))
    priority = {"homework": 0, "fixpatch": 0, "mock": 0, "upload": 1, "previous": 2, "reference": 3}
    return sorted(out, key=lambda c: (priority.get(c.group, 9), -(aware(c.created_at).timestamp() if c.created_at else 0)))


@router.get("/class/{session_id}/candidates", response_model=List[CandidateOut])
def candidates(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    picked = {(m.source_kind, m.source_id) for m in materials_of(db, scope.session.id)}
    picked |= {("board", m.board_id) for m in materials_of(db, scope.session.id) if m.board_id}
    return [CandidateOut(source_kind=c.kind, source_id=c.id, title=c.title, subtitle=c.subtitle, group=c.group,
                         content_type=c.ctype, size=c.size or 0, created_at=aware(c.created_at),
                         picked=(c.kind, c.id) in picked, assignment_id=c.assignment_id, exam_id=c.exam_id,
                         attempt_id=c.attempt_id, submitted_by=c.submitted_by, review_state=c.review_state) for c in collect(db, scope)]


@router.get("/class/{session_id}/submission-assignments")
def submission_assignments(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    rows = (db.query(Assignment).filter(Assignment.student_id == scope.student_id,
            Assignment.deleted_at.is_(None), Assignment.cancelled_at.is_(None))
            .order_by(Assignment.created_at.desc()).limit(100).all())
    return [{"id": a.id, "title": a.title, "kind": "mock" if db.query(MockTask.id).filter(MockTask.assignment_id == a.id).first()
             else "fixpatch" if db.query(FixPatch.id).filter(FixPatch.assignment_id == a.id).first() else "homework"}
            for a in rows]


@router.post("/class/{session_id}/proxy-submissions", status_code=201)
async def proxy_submissions(
    files: List[UploadFile] = File(...), assignment_id: Optional[int] = Form(None),
    title: Optional[str] = Form(None), series: Optional[str] = Form(None),
    submitted_at: datetime = Form(...), purpose: str = Form("result"),
    scope: Scope = Depends(class_scope), db: Session = Depends(get_db),
):
    """Append teacher-received files to this student's real submission history."""
    writable(scope)
    stamp = aware(submitted_at)
    if stamp is None or stamp > now_utc() + timedelta(days=1):
        raise HTTPException(status_code=422, detail="실제 제출일을 확인해 주세요.")
    if not files or len(files) > 15:
        raise HTTPException(status_code=422, detail="파일은 1~15개 올릴 수 있어요.")
    if assignment_id is not None:
        assignment = db.query(Assignment).filter(Assignment.id == assignment_id,
            Assignment.student_id == scope.student_id, Assignment.deleted_at.is_(None),
            Assignment.cancelled_at.is_(None)).first()
        if assignment is None:
            raise HTTPException(status_code=404, detail="이 학생의 과제를 찾을 수 없어요.")
    else:
        name = (title or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail="새 과제 이름을 적어 주세요.")
        if series in ("FIX", "PATCH"):
            from .v2_fixpatch import create_fixpatch
            assignment = create_fixpatch(db, student_id=scope.student_id, series=series,
                name=name, due_at=stamp, lesson_id=scope.session.lesson_id)
        elif not series:
            assignment = Assignment(student_id=scope.student_id, lesson_id=scope.session.lesson_id,
                title=name[:150], due_at=stamp)
            db.add(assignment)
            db.flush()
        else:
            raise HTTPException(status_code=422, detail="과제 종류를 확인해 주세요.")
    mock_task = db.query(MockTask).filter(MockTask.assignment_id == assignment.id).first()
    if mock_task and purpose not in ("result", "note"):
        raise HTTPException(status_code=422, detail="모의고사 풀이 또는 오답노트를 골라 주세요.")
    if mock_task:
        attempt = db.query(MockAttempt).filter(MockAttempt.assignment_id == assignment.id,
            MockAttempt.student_id == scope.student_id).first()
        if attempt is None:
            raise HTTPException(status_code=409, detail="모의고사 응시 기록이 없어요.")
    keep_completed_state = (
        assignment.status == "done"
        or assignment.teacher_completed_at is not None
        or bool(mock_task and attempt and attempt.status == "confirmed")
    )
    uploaded = []
    for f in files:
        ctype = (f.content_type or "").lower()
        if ctype not in ("application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"):
            raise HTTPException(status_code=415, detail=f"{f.filename}: PDF나 사진만 올릴 수 있어요.")
        data = await f.read()
        if not data or len(data) > MAX_FILE_BYTES:
            raise HTTPException(status_code=413, detail=f"{f.filename}: 빈 파일 또는 20MB 초과 파일이에요.")
        row = (MockFile(attempt_id=attempt.id, purpose=purpose, file_name=(f.filename or "file")[:200],
            content_type=ctype, size=len(data), data=data, submitted_at=stamp, submitted_by="teacher") if mock_task else
            Submission(assignment_id=assignment.id, file_name=(f.filename or "file")[:200],
            content_type=ctype, size=len(data), data=data, submitted_at=stamp, submitted_by="teacher"))
        db.add(row)
        uploaded.append(row)
    if mock_task:
        if not keep_completed_state and attempt.status != "confirmed":
            if purpose == "result":
                attempt.result_submitted_at = stamp
            else:
                attempt.note_submitted_at = stamp
            attempt.status = "submitted"
            from .v2_mock import sync_assignment
            sync_assignment(db, attempt, mock_task)
    else:
        if not keep_completed_state:
            assignment.status = "submitted"
            assignment.submitted_at = stamp
    db.commit()
    return {"assignment_id": assignment.id, "files_added": len(uploaded), "submitted_by": "teacher"}


@router.post("/admin/assignments/{assignment_id}/proxy-submissions", status_code=201)
async def admin_proxy_submissions(
    assignment_id: int, files: List[UploadFile] = File(...), submitted_at: datetime = Form(...),
    purpose: str = Form("result"), db: Session = Depends(get_db), _admin=Depends(require_admin),
):
    """The assignment detail screen uses the same validation and append behavior as CLASS."""
    assignment = db.query(Assignment).filter(Assignment.id == assignment_id).first()
    if assignment is None or assignment.deleted_at is not None or assignment.cancelled_at is not None:
        raise HTTPException(status_code=404, detail="과제를 찾을 수 없어요.")
    scope = Scope(ClassSession(student_id=assignment.student_id, lesson_id=assignment.lesson_id, status="live"), None)
    return await proxy_submissions(files, assignment_id, None, None, submitted_at, purpose, scope, db)


class PickItem(BaseModel):
    source_kind: Literal["submission", "assignment_material", "mock_file", "class_file", "board"]
    source_id: int
    title: Optional[str] = None


class MaterialsIn(BaseModel):
    items: List[PickItem]


def board_of_student(db: Session, student_id: int, board_id: int) -> ClassBoard:
    b = db.query(ClassBoard).filter(ClassBoard.id == board_id, ClassBoard.student_id == student_id).first()
    if b is None:
        raise HTTPException(status_code=404, detail="판서를 찾을 수 없어요.")
    return b


def existing_board_for(db: Session, student_id: int, kind: str, sid: int) -> Optional[ClassBoard]:
    return (db.query(ClassBoard).filter(ClassBoard.student_id == student_id, ClassBoard.source_kind == kind,
                                        ClassBoard.source_id == sid).order_by(ClassBoard.id).first())


@router.put("/class/{session_id}/materials", response_model=SessionOut)
def set_materials(payload: MaterialsIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """오늘 쓸 자료와 순서. 목록에서 뺀 자료는 수업 자료에서만 빠져요 (판서·원본은 그대로)."""
    writable(scope)
    sid = scope.student_id
    current = {(m.source_kind, m.source_id): m for m in materials_of(db, scope.session.id)}
    keep = set()
    for pos, it in enumerate(payload.items[:60]):
        key = (it.source_kind, it.source_id)
        if key in keep:
            continue
        keep.add(key)
        m = current.get(key)
        if m is None:
            if it.source_kind == "board":
                b = board_of_student(db, sid, it.source_id)
                m = ClassMaterial(session_id=scope.session.id, student_id=sid, source_kind="board", source_id=b.id,
                                  board_id=b.id, title=b.title, status="planned")
            else:
                src = resolve_source(db, sid, it.source_kind, it.source_id)
                b = existing_board_for(db, sid, it.source_kind, it.source_id)
                m = ClassMaterial(session_id=scope.session.id, student_id=sid, source_kind=it.source_kind,
                                  source_id=it.source_id, board_id=b.id if b else None, title=src.title, status="planned")
            db.add(m)
        if it.title and it.title.strip():
            m.title = it.title.strip()[:200]
        m.position = pos
    for key, m in current.items():
        if key not in keep:
            db.delete(m)
    db.commit()
    return session_out(db, scope)


class MaterialPatch(BaseModel):
    status: Optional[Literal["planned", "in_progress", "done", "unresolved"]] = None
    title: Optional[str] = None


@router.patch("/class/{session_id}/materials/{material_id}", response_model=MaterialOut)
def patch_material(material_id: int, payload: MaterialPatch, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    writable(scope)
    m = db.query(ClassMaterial).filter(ClassMaterial.id == material_id, ClassMaterial.session_id == scope.session.id).first()
    if m is None:
        raise HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    if payload.status:
        m.status = payload.status
    if payload.title is not None and payload.title.strip():
        m.title = payload.title.strip()[:200]
    db.commit()
    return material_out(db, m)


@router.get("/class/{session_id}/source/{kind}/{source_id}")
def source_file(kind: str, source_id: int, download: bool = False, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """원본 그대로. 이 수업 학생의 파일만 (다른 학생 id를 넣으면 404)."""
    if kind == "board":
        b = board_of_student(db, scope.student_id, source_id)
        if not b.base_file_id:
            raise HTTPException(status_code=404, detail="백지 판서는 원본이 없어요.")
        cf = db.query(ClassFile).filter(ClassFile.id == b.base_file_id).first()
        return file_response(db.query(ClassFile.data).filter(ClassFile.id == cf.id).scalar(), cf.content_type, cf.file_name, download)
    if kind not in SOURCE_KINDS:
        raise HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    src = resolve_source(db, scope.student_id, kind, source_id)
    name = src.title.split(" · ")[-1] if " · " in src.title else src.title
    return file_response(src.loader(), src.ctype, name, download)


def store_class_file(db: Session, student_id: int, data: bytes, name: str, ctype: str, origin: str) -> ClassFile:
    digest = hashlib.sha256(data).hexdigest()
    cf = db.query(ClassFile).filter(ClassFile.student_id == student_id, ClassFile.sha256 == digest).first()
    if cf is not None:
        if origin != "pinned" and cf.origin == "pinned":
            cf.origin = origin  # 같은 파일을 직접 올리면 목록에도 보이게
        return cf
    cf = ClassFile(student_id=student_id, origin=origin, file_name=(name or "file")[:200], content_type=ctype,
                   size=len(data), sha256=digest, data=data)
    db.add(cf)
    try:
        db.flush()
    except IntegrityError:  # 동시에 같은 파일
        db.rollback()
        cf = db.query(ClassFile).filter(ClassFile.student_id == student_id, ClassFile.sha256 == digest).first()
    return cf


@router.post("/class/{session_id}/files", response_model=SessionOut)
async def upload_files(
    files: List[UploadFile] = File(...),
    origin: str = Form("upload"),
    title: Optional[str] = Form(None),
    scope: Scope = Depends(class_scope),
    db: Session = Depends(get_db),
):
    """직접 올린 PDF·사진, 또는 사진을 묶어 만든 PDF. 같은 파일은 한 번만 저장 (sha256)."""
    writable(scope)
    if origin not in ("upload", "images_pdf"):
        raise HTTPException(status_code=422, detail="알 수 없는 파일 종류예요.")
    if not files or len(files) > 15:
        raise HTTPException(status_code=422, detail="파일은 1~15개 올릴 수 있어요.")
    mats = materials_of(db, scope.session.id)
    pos = (max([m.position for m in mats]) + 1) if mats else 0
    for f in files:
        ctype = (f.content_type or "").lower()
        if ctype != "application/pdf" and not is_image(ctype):
            raise HTTPException(status_code=415, detail=f"{f.filename}: PDF나 사진만 올릴 수 있어요.")
        data = await f.read()
        if not data:
            raise HTTPException(status_code=422, detail=f"{f.filename}: 빈 파일이에요.")
        if len(data) > MAX_FILE_BYTES:
            raise HTTPException(status_code=413, detail=f"{f.filename}: 파일 하나는 20MB까지 올릴 수 있어요.")
        name = (title.strip() + ".pdf") if (title and title.strip() and origin == "images_pdf") else (f.filename or "file")
        cf = store_class_file(db, scope.student_id, data, name, ctype, origin)
        if not any(m.source_kind == "class_file" and m.source_id == cf.id for m in mats):
            m = ClassMaterial(session_id=scope.session.id, student_id=scope.student_id, source_kind="class_file",
                              source_id=cf.id, title=cf.file_name, position=pos, status="planned")
            db.add(m)
            mats.append(m)
            pos += 1
    db.commit()
    return session_out(db, scope)


# ---------------------------------------------------------------- 판서 문서


def board_out(db: Session, b: ClassBoard) -> BoardOut:
    pages = db.query(ClassBoardPage).filter(ClassBoardPage.board_id == b.id).all()
    ctype = db.query(ClassFile.content_type).filter(ClassFile.id == b.base_file_id).scalar() if b.base_file_id else None
    return BoardOut(id=b.id, title=b.title, base_file_id=b.base_file_id, base_content_type=ctype,
                    layout=jload(b.layout, []), rev=b.rev,
                    pages=[PageOut(key=p.page_key, ink=jload(p.ink, {"v": 1, "items": []}), rev=p.rev) for p in pages],
                    published_versions=db.query(ClassBoardVersion).filter(ClassBoardVersion.board_id == b.id,
                                                                         ClassBoardVersion.unpublished_at.is_(None)).count())


class BoardIn(BaseModel):
    material_id: Optional[int] = None
    blank: bool = False
    title: Optional[str] = None
    page_count: Optional[int] = Field(default=None, ge=1, le=500)  # 원본 페이지 수 (브라우저가 PDF를 열어 셈)
    bg: Literal["plain", "grid", "lines"] = "grid"


def initial_layout(page_count: int) -> List[Dict[str, Any]]:
    return [{"key": f"p{i}", "src": "base", "n": i} for i in range(1, page_count + 1)]


@router.post("/class/{session_id}/boards", response_model=BoardOut)
def open_board(payload: BoardIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """자료에 판서 시작 → 원본을 한 번 고정(같은 파일이면 재사용)하고 판서 문서를 열어요.
    같은 원본의 판서가 이미 있으면 그 문서를 이어서 써요. 백지 판서는 새 문서."""
    writable(scope)
    sid = scope.student_id
    s = scope.session
    if payload.blank:
        n = db.query(ClassBoard).filter(ClassBoard.student_id == sid, ClassBoard.base_file_id.is_(None)).count() + 1
        title = (payload.title or "").strip() or f"판서 {n}"
        b = ClassBoard(student_id=sid, title=title[:200], base_file_id=None,
                       layout=jdump([{"key": "b1", "src": "blank", "size": "A4", "bg": payload.bg}]), rev=1,
                       created_session_id=s.id, last_session_id=s.id)
        db.add(b)
        db.flush()
        mats = materials_of(db, s.id)
        db.add(ClassMaterial(session_id=s.id, student_id=sid, source_kind="board", source_id=b.id, board_id=b.id,
                             title=b.title, position=(max([m.position for m in mats]) + 1) if mats else 0, status="in_progress"))
        db.commit()
        return board_out(db, b)
    m = db.query(ClassMaterial).filter(ClassMaterial.id == payload.material_id, ClassMaterial.session_id == s.id).first()
    if m is None:
        raise HTTPException(status_code=404, detail="자료를 찾을 수 없어요.")
    if m.board_id:
        b = board_of_student(db, sid, m.board_id)
        if payload.page_count and not jload(b.layout, []):
            b.layout = jdump(initial_layout(payload.page_count))
            db.commit()
        return board_out(db, b)
    b = existing_board_for(db, sid, m.source_kind, m.source_id)
    if b is None:
        if not payload.page_count:
            raise HTTPException(status_code=422, detail="원본 페이지 수가 필요해요.")
        src = resolve_source(db, sid, m.source_kind, m.source_id)
        data = src.loader()
        name = src.title.split(" · ")[-1] if " · " in src.title else src.title
        pinned = store_class_file(db, sid, data, name, src.ctype, "pinned") if m.source_kind != "class_file" else \
            db.query(ClassFile).filter(ClassFile.id == m.source_id).first()
        b = (db.query(ClassBoard).filter(ClassBoard.student_id == sid, ClassBoard.base_file_id == pinned.id)
             .order_by(ClassBoard.id).first())  # 같은 파일이 다른 경로로 들어온 경우도 같은 판서
        if b is None:
            b = ClassBoard(student_id=sid, title=m.title, base_file_id=pinned.id, source_kind=m.source_kind,
                           source_id=m.source_id, layout=jdump(initial_layout(payload.page_count)), rev=1,
                           created_session_id=s.id, last_session_id=s.id)
            db.add(b)
            db.flush()
    m.board_id = b.id
    if m.status == "planned":
        m.status = "in_progress"
    db.commit()
    return board_out(db, b)


@router.get("/class/{session_id}/boards/{board_id}", response_model=BoardOut)
def get_board(board_id: int, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    return board_out(db, board_of_student(db, scope.student_id, board_id))


class LayoutIn(BaseModel):
    base_rev: int
    layout: List[Dict[str, Any]]
    title: Optional[str] = None


def clean_layout(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out, keys = [], set()
    for it in items[:600]:
        key = str(it.get("key", ""))[:40]
        src = it.get("src")
        if not key or key in keys or src not in ("base", "blank", "space"):
            raise HTTPException(status_code=422, detail="페이지 구성이 올바르지 않아요.")
        keys.add(key)
        row: Dict[str, Any] = {"key": key, "src": src}
        if src == "base":
            row["n"] = int(it.get("n", 0))
            if row["n"] < 1:
                raise HTTPException(status_code=422, detail="페이지 구성이 올바르지 않아요.")
        if src == "blank":
            row["size"] = "A4"
            row["bg"] = it.get("bg") if it.get("bg") in ("plain", "grid", "lines") else "grid"
        if src == "space":
            row["h"] = max(0.15, min(1.0, float(it.get("h", 0.5))))
            row["bg"] = it.get("bg") if it.get("bg") in ("plain", "grid", "lines") else "plain"
            if it.get("w"):
                row["w"] = max(100.0, min(2000.0, float(it["w"])))
        if it.get("hidden"):
            row["hidden"] = True
        out.append(row)
    return out


@router.put("/class/{session_id}/boards/{board_id}/layout", response_model=BoardOut)
def save_layout(board_id: int, payload: LayoutIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """빈 페이지·풀이 공간 추가, 페이지 이동·삭제. 원본 PDF는 그대로, 순서만 바뀌어요."""
    writable(scope)
    b = board_of_student(db, scope.student_id, board_id)
    if payload.base_rev != b.rev:
        raise HTTPException(status_code=409, detail={"message": "다른 곳에서 페이지 구성이 바뀌었어요.", "board": board_out(db, b).model_dump(mode="json")})
    b.layout = jdump(clean_layout(payload.layout))
    if payload.title and payload.title.strip():
        b.title = payload.title.strip()[:200]
    b.rev += 1
    b.last_session_id = scope.session.id
    db.commit()
    return board_out(db, b)


class InkIn(BaseModel):
    base_rev: int  # 0 = new page
    ink: Dict[str, Any]
    client_id: str = Field(min_length=1, max_length=64)


class InkOut(BaseModel):
    key: str
    rev: int
    ink: Dict[str, Any]
    merged: bool


def merge_ink(server: Dict[str, Any], mine: Dict[str, Any], deleted_by_me: set) -> Dict[str, Any]:
    """두 탭이 같은 페이지를 썼을 때: 획 id 기준 합집합. 내가 지운 획만 빠져요."""
    by_id: Dict[str, Any] = {}
    for it in server.get("items", []):
        if isinstance(it, dict) and it.get("id") and it["id"] not in deleted_by_me:
            by_id[it["id"]] = it
    for it in mine.get("items", []):
        if isinstance(it, dict) and it.get("id"):
            by_id[it["id"]] = it
    return {"v": 1, "items": list(by_id.values())}


@router.put("/class/{session_id}/boards/{board_id}/pages/{page_key}", response_model=InkOut)
def save_page(board_id: int, page_key: str, payload: InkIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """페이지 필기 저장. 같은 내용을 여러 번 보내도 결과가 같아요 (재시도 안전).
    base_rev가 다르면: 같은 탭이 보낸 것이면 그대로 덮고, 다른 탭이면 획 단위로 합쳐요 (잃지 않음)."""
    writable(scope)
    b = board_of_student(db, scope.student_id, board_id)
    keys = {it.get("key") for it in jload(b.layout, [])}
    if page_key not in keys:
        raise HTTPException(status_code=404, detail="페이지를 찾을 수 없어요.")
    raw = jdump(payload.ink)
    if len(raw) > MAX_INK_BYTES:
        raise HTTPException(status_code=413, detail="한 페이지 필기가 너무 커요. 페이지를 나눠 주세요.")
    items = payload.ink.get("items")
    if not isinstance(items, list):
        raise HTTPException(status_code=422, detail="필기 형식이 올바르지 않아요.")
    deleted = set(x for x in (payload.ink.get("deleted") or []) if isinstance(x, str))
    mine = {"v": 1, "items": items}
    p = db.query(ClassBoardPage).filter(ClassBoardPage.board_id == b.id, ClassBoardPage.page_key == page_key).first()
    merged = False
    if p is None:
        p = ClassBoardPage(board_id=b.id, page_key=page_key, ink=jdump(mine), rev=1, client_id=payload.client_id, session_id=scope.session.id)
        db.add(p)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            p = db.query(ClassBoardPage).filter(ClassBoardPage.board_id == b.id, ClassBoardPage.page_key == page_key).first()
            merged = True
            p.ink = jdump(merge_ink(jload(p.ink, {}), mine, deleted))
            p.rev += 1
    elif payload.base_rev == p.rev or p.client_id == payload.client_id:
        if jdump(mine) != p.ink:
            p.ink = jdump(mine)
            p.rev += 1
    else:
        merged = True
        p.ink = jdump(merge_ink(jload(p.ink, {}), mine, deleted))
        p.rev += 1
    p.client_id = payload.client_id
    p.session_id = scope.session.id
    b.last_session_id = scope.session.id
    db.commit()
    return InkOut(key=page_key, rev=p.rev, ink=jload(p.ink, {}), merged=merged)


# ---------------------------------------------------------------- 미해결


def page_label(layout: List[Dict[str, Any]], key: str) -> str:
    vis = [it for it in layout if not it.get("hidden")]
    for i, it in enumerate(vis, start=1):
        if it.get("key") == key:
            return f"{i}페이지"
    return "페이지"


def unresolved_out(db: Session, u: ClassUnresolved, session_id: int) -> UnresolvedOut:
    b = db.query(ClassBoard).filter(ClassBoard.id == u.board_id).first()
    return UnresolvedOut(id=u.id, board_id=u.board_id, board_title=b.title if b else "", page_key=u.page_key,
                         page_label=page_label(jload(b.layout, []) if b else [], u.page_key), question_no=u.question_no,
                         memo=u.memo, view=jload(u.view, {}), resolved=u.resolved_at is not None,
                         resolved_at=aware(u.resolved_at), opened_this_session=u.opened_session_id == session_id,
                         created_at=aware(u.created_at) or now_utc())


@router.get("/class/{session_id}/unresolved", response_model=List[UnresolvedOut])
def list_unresolved(include_resolved: bool = False, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    q = db.query(ClassUnresolved).filter(ClassUnresolved.student_id == scope.student_id)
    if not include_resolved:
        q = q.filter(or_(ClassUnresolved.resolved_at.is_(None), ClassUnresolved.resolved_session_id == scope.session.id))
    return [unresolved_out(db, u, scope.session.id) for u in q.order_by(ClassUnresolved.created_at).all()]


class UnresolvedIn(BaseModel):
    board_id: int
    page_key: str
    question_no: Optional[str] = None
    memo: Optional[str] = None
    view: Dict[str, Any] = {}


@router.post("/class/{session_id}/unresolved", response_model=UnresolvedOut)
def add_unresolved(payload: UnresolvedIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    writable(scope)
    b = board_of_student(db, scope.student_id, payload.board_id)
    if payload.page_key not in {it.get("key") for it in jload(b.layout, [])}:
        raise HTTPException(status_code=404, detail="페이지를 찾을 수 없어요.")
    u = ClassUnresolved(student_id=scope.student_id, board_id=b.id, page_key=payload.page_key,
                        question_no=(payload.question_no or "").strip()[:20] or None,
                        memo=(payload.memo or "").strip()[:300] or None, view=jdump(payload.view)[:500],
                        opened_session_id=scope.session.id)
    db.add(u)
    for m in materials_of(db, scope.session.id):
        if m.board_id == b.id:
            m.status = "unresolved"
    db.commit()
    return unresolved_out(db, u, scope.session.id)


class UnresolvedPatch(BaseModel):
    resolved: Optional[bool] = None
    memo: Optional[str] = None
    question_no: Optional[str] = None


@router.patch("/class/{session_id}/unresolved/{uid}", response_model=UnresolvedOut)
def patch_unresolved(uid: int, payload: UnresolvedPatch, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """해결 완료: 목록에서 빠지지만 기록은 남아요."""
    writable(scope)
    u = db.query(ClassUnresolved).filter(ClassUnresolved.id == uid, ClassUnresolved.student_id == scope.student_id).first()
    if u is None:
        raise HTTPException(status_code=404, detail="미해결 문제를 찾을 수 없어요.")
    if payload.memo is not None:
        u.memo = payload.memo.strip()[:300] or None
    if payload.question_no is not None:
        u.question_no = payload.question_no.strip()[:20] or None
    if payload.resolved is True and u.resolved_at is None:
        u.resolved_at = now_utc()
        u.resolved_session_id = scope.session.id
    elif payload.resolved is False:
        u.resolved_at = None
        u.resolved_session_id = None
    db.flush()
    still = db.query(ClassUnresolved).filter(ClassUnresolved.board_id == u.board_id, ClassUnresolved.resolved_at.is_(None)).count()
    for m in materials_of(db, scope.session.id):
        if m.board_id == u.board_id:
            if still == 0 and m.status == "unresolved":
                m.status = "in_progress"
            elif still > 0:
                m.status = "unresolved"
    db.commit()
    return unresolved_out(db, u, scope.session.id)


# ---------------------------------------------------------------- 수업 마무리 (리포트는 2.1과 같은 저장소)


class ClassReport(BaseModel):
    """리포트 칸. 비공개 메모는 일부러 없어요 — CLASS에서는 읽지도, 돌려주지도, 바꾸지도 않아요."""

    topics: str = ""
    good: str = ""
    fix: str = ""
    next_prep: str = ""
    understanding: Optional[int] = None


class WrapBoard(BaseModel):
    board_id: int
    title: str
    page_count: int
    written_this_session: bool
    published_versions: int
    latest_version_id: Optional[int]
    changed_since_publish: bool


class VersionOut(BaseModel):
    id: int
    board_id: int
    title: str
    version_no: int
    page_count: int
    published_at: datetime
    unpublished_at: Optional[datetime]
    replaced: bool
    lesson_date: Optional[str]


class WrapupOut(BaseModel):
    session: SessionOut
    duration_minutes: int
    materials_done: List[str]
    materials_in_progress: List[str]
    unresolved_open: List[UnresolvedOut]
    resolved_this_session: List[UnresolvedOut]
    boards: List[WrapBoard]
    versions: List[VersionOut]
    report: ClassReport
    report_published: bool


def visible_pages(layout: List[Dict[str, Any]]) -> int:
    return len([it for it in layout if not it.get("hidden")])


def lesson_or_409(scope: Scope) -> Lesson:
    if scope.lesson is None:
        raise HTTPException(status_code=409, detail="수업 기록이 지워져서 리포트를 쓸 수 없어요. 판서 공개만 할 수 있어요.")
    return scope.lesson


def class_report(db: Session, lesson: Optional[Lesson]) -> ClassReport:
    if lesson is None:
        return ClassReport()
    w = db.query(LessonWrapup).filter(LessonWrapup.lesson_id == lesson.id).first()
    if w is not None and w.report_json:
        r = jload(w.report_json, {})
        return ClassReport(topics=r.get("topics") or "", good=r.get("good") or "", fix=r.get("fix") or "",
                           next_prep=r.get("next_prep") or "", understanding=r.get("understanding"))
    fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson.id).first()
    return ClassReport(topics=lesson.topics or "", good=(fb.good if fb else "") or "", fix=(fb.fix if fb else "") or "",
                       next_prep=(fb.next_prep if fb else "") or "", understanding=fb.understanding if fb else None)


def version_out(db: Session, v: ClassBoardVersion) -> VersionOut:
    d = None
    if v.lesson_id:
        st = db.query(Lesson.starts_at).filter(Lesson.id == v.lesson_id).scalar()
        if st:
            k = kst_date(st)
            d = f"{k.year}-{k.month:02d}-{k.day:02d}"
    return VersionOut(id=v.id, board_id=v.board_id, title=v.title, version_no=v.version_no, page_count=v.page_count,
                      published_at=aware(v.published_at), unpublished_at=aware(v.unpublished_at), replaced=v.replaced_by is not None,
                      lesson_date=d)


def session_boards(db: Session, scope: Scope) -> List[ClassBoard]:
    ids = []
    for m in materials_of(db, scope.session.id):
        if m.board_id and m.board_id not in ids:
            ids.append(m.board_id)
    for (bid,) in db.query(ClassBoardPage.board_id).filter(ClassBoardPage.session_id == scope.session.id).distinct().all():
        if bid not in ids:
            ids.append(bid)
    return [b for b in (db.query(ClassBoard).filter(ClassBoard.id == i, ClassBoard.student_id == scope.student_id).first() for i in ids) if b]


def snapshot_of(db: Session, b: ClassBoard) -> Dict[str, Any]:
    pages = {p.page_key: jload(p.ink, {"v": 1, "items": []})
             for p in db.query(ClassBoardPage).filter(ClassBoardPage.board_id == b.id).all()}
    return {"layout": jload(b.layout, []), "pages": pages}


def publish_board_version(db: Session, s: ClassSession, b: ClassBoard, title: Optional[str], now: datetime) -> ClassBoardVersion:
    """판서 하나를 지금 상태로 얼려 학생에게 공개 (CLASS 마무리·관리자 수업 자료 탭이 같이 써요)."""
    snap = snapshot_of(db, b)
    layout = snap["layout"]
    if not layout:
        raise HTTPException(status_code=422, detail=f"{b.title}: 페이지가 없어요.")
    prev = (db.query(ClassBoardVersion).filter(ClassBoardVersion.board_id == b.id)
            .order_by(ClassBoardVersion.version_no.desc()).first())
    v = ClassBoardVersion(board_id=b.id, student_id=b.student_id, session_id=s.id, lesson_id=s.lesson_id,
                          version_no=(prev.version_no + 1) if prev else 1,
                          title=((title or "").strip() or b.title)[:200], base_file_id=b.base_file_id,
                          snapshot=jdump(snap), page_count=visible_pages(layout), published_at=now)
    db.add(v)
    db.flush()
    # 같은 수업에서 같은 판서를 다시 공개하면 = 수정본 재게시 (이전 공개본은 기록으로 남고 목록에서 빠짐)
    for old in db.query(ClassBoardVersion).filter(ClassBoardVersion.board_id == b.id, ClassBoardVersion.id != v.id,
                                                  ClassBoardVersion.session_id == s.id,
                                                  ClassBoardVersion.unpublished_at.is_(None)).all():
        old.replaced_by = v.id
        old.unpublished_at = now
    return v


def wrapup_out(db: Session, scope: Scope) -> WrapupOut:
    s = scope.session
    mats = materials_of(db, s.id)
    boards = []
    for b in session_boards(db, scope):
        written = db.query(ClassBoardPage.id).filter(ClassBoardPage.board_id == b.id, ClassBoardPage.session_id == s.id).first() is not None
        latest = (db.query(ClassBoardVersion).filter(ClassBoardVersion.board_id == b.id, ClassBoardVersion.unpublished_at.is_(None))
                  .order_by(ClassBoardVersion.version_no.desc()).first())
        changed = latest is None or jdump(snapshot_of(db, b)) != latest.snapshot
        boards.append(WrapBoard(board_id=b.id, title=b.title, page_count=visible_pages(jload(b.layout, [])),
                                written_this_session=written,
                                published_versions=db.query(ClassBoardVersion).filter(ClassBoardVersion.board_id == b.id,
                                                                                     ClassBoardVersion.unpublished_at.is_(None)).count(),
                                latest_version_id=latest.id if latest else None, changed_since_publish=changed))
    unres = db.query(ClassUnresolved).filter(ClassUnresolved.student_id == scope.student_id).all()
    fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == scope.lesson.id).first() if scope.lesson else None
    versions = (db.query(ClassBoardVersion).filter(ClassBoardVersion.student_id == scope.student_id)
                .order_by(ClassBoardVersion.published_at.desc()).limit(40).all())
    return WrapupOut(
        session=session_out(db, scope),
        duration_minutes=round(duration_seconds(s) / 60),
        materials_done=[m.title for m in mats if m.status == "done"],
        materials_in_progress=[m.title for m in mats if m.status in ("in_progress", "unresolved")],
        unresolved_open=[unresolved_out(db, u, s.id) for u in unres if u.resolved_at is None],
        resolved_this_session=[unresolved_out(db, u, s.id) for u in unres if u.resolved_session_id == s.id],
        boards=boards,
        versions=[version_out(db, v) for v in versions],
        report=class_report(db, scope.lesson),
        report_published=bool(fb and fb.is_published),
    )


@router.get("/class/{session_id}/wrapup", response_model=WrapupOut)
def get_wrapup(scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    return wrapup_out(db, scope)


def save_report_draft(db: Session, lesson: Lesson, r: ClassReport, status: Optional[str] = None) -> LessonWrapup:
    """2.1 마무리 초안과 같은 줄에 저장. 비공개 메모·틀린 문항 등 CLASS에 없는 키는 그대로 둬요."""
    w = db.query(LessonWrapup).filter(LessonWrapup.lesson_id == lesson.id).first()
    if w is None:
        w = LessonWrapup(lesson_id=lesson.id, status="draft")
        db.add(w)
        db.flush()
    base = jload(w.report_json, None)
    if base is None:
        fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson.id).first()
        base = {"topics": lesson.topics or "", "good": (fb.good if fb else "") or "", "fix": (fb.fix if fb else "") or "",
                "next_prep": (fb.next_prep if fb else "") or "", "understanding": fb.understanding if fb else None,
                "wrong_items": [x for x in ((fb.wrong_items if fb else "") or "").split(",") if x.strip()],
                "private_memo": (fb.private_memo if fb else "") or "", "sources": {}}
    for k in ("topics", "good", "fix", "next_prep", "understanding"):
        base[k] = getattr(r, k)
    w.report_json = jdump(base)
    if status:
        w.status = status
    return w


@router.put("/class/{session_id}/wrapup", response_model=WrapupOut)
def save_wrapup(payload: ClassReport, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """자동 저장 — 학생에게는 안 보여요. 공개는 '확인 후 공개'에서만."""
    lesson = lesson_or_409(scope)
    if payload.understanding is not None and not 1 <= payload.understanding <= 5:
        raise HTTPException(status_code=422, detail="이해도는 1부터 5까지예요.")
    save_report_draft(db, lesson, payload)
    db.commit()
    return wrapup_out(db, scope)


class PublishBoard(BaseModel):
    board_id: int
    title: Optional[str] = None


class PublishIn(BaseModel):
    report: Optional[ClassReport] = None
    publish_report: bool = True
    boards: List[PublishBoard] = []


class PublishOut(BaseModel):
    message: str
    version_ids: List[int]
    report_published: bool


@router.post("/class/{session_id}/publish", response_model=PublishOut)
def publish(payload: PublishIn, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """확인 후 공개: 리포트(2.1과 같은 LessonFeedback) + 고른 판서의 공개본(스냅샷)을 한 트랜잭션으로.
    공개본은 그 순간의 필기를 얼린 것 — 이후 필기를 계속해도 학생 화면은 바뀌지 않아요."""
    s = scope.session
    if s.status == "live":
        raise HTTPException(status_code=409, detail="수업을 먼저 종료해 주세요.")
    if payload.report is None and not payload.boards:
        raise HTTPException(status_code=422, detail="공개할 리포트나 판서를 골라 주세요.")
    r = payload.report
    if r is not None and r.understanding is not None and not 1 <= r.understanding <= 5:
        raise HTTPException(status_code=422, detail="이해도는 1부터 5까지예요.")
    now = now_utc()
    created: List[int] = []
    try:
        if r is not None:
            lesson = lesson_or_409(scope)
            w = save_report_draft(db, lesson, r, status="published" if payload.publish_report else "saved")
            fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson.id).first()
            if fb is None:
                fb = LessonFeedback(lesson_id=lesson.id)
                db.add(fb)
            fb.good = r.good.strip() or None
            fb.fix = r.fix.strip() or None
            fb.next_prep = r.next_prep.strip() or None
            fb.understanding = r.understanding
            fb.is_published = payload.publish_report
            # fb.private_memo / fb.wrong_items: CLASS는 손대지 않아요 (관리자 화면 몫).
            if r.topics.strip():
                lesson.topics = r.topics.strip()[:300]
            if payload.publish_report:
                w.published_at = now
        for pb in payload.boards:
            b = board_of_student(db, scope.student_id, pb.board_id)
            created.append(publish_board_version(db, s, b, pb.title, now).id)
        s.status = "wrapped"
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"공개하다 문제가 생겼어요 ({type(exc).__name__}). 아무것도 바뀌지 않았어요.")
    bits = []
    if r is not None:
        bits.append("리포트를 " + ("공개했어요" if payload.publish_report else "저장했어요 (공개 안 함)"))
    if created:
        bits.append(f"판서 {len(created)}개를 학생 성장 기록(판서 모아보기)에 올렸어요")
    return PublishOut(message=", ".join(bits) + ".", version_ids=created, report_published=bool(r is not None and payload.publish_report))


@router.post("/class/{session_id}/versions/{version_id}/unpublish", response_model=VersionOut)
def unpublish(version_id: int, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id, ClassBoardVersion.student_id == scope.student_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="공개본을 찾을 수 없어요.")
    if v.unpublished_at is None:
        v.unpublished_at = now_utc()
        db.commit()
    return version_out(db, v)


@router.post("/class/{session_id}/versions/{version_id}/republish", response_model=VersionOut)
def republish(version_id: int, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    """공개 취소한 판서를 다시 공개 (같은 스냅샷 그대로)."""
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id, ClassBoardVersion.student_id == scope.student_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="공개본을 찾을 수 없어요.")
    if v.replaced_by is not None:
        raise HTTPException(status_code=409, detail="더 새 공개본이 있어요.")
    v.unpublished_at = None
    db.commit()
    return version_out(db, v)


@router.get("/class/{session_id}/versions/{version_id}")
def class_version(version_id: int, scope: Scope = Depends(class_scope), db: Session = Depends(get_db)):
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id, ClassBoardVersion.student_id == scope.student_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="공개본을 찾을 수 없어요.")
    return {"version": version_out(db, v).model_dump(mode="json"), "snapshot": jload(v.snapshot, {}), "has_base": bool(v.base_file_id)}


# ---------------------------------------------------------------- 학생: 성장기록의 판서


class StudentBoardLesson(BaseModel):
    lesson_id: Optional[int]
    date: Optional[str]
    title: str
    versions: List[VersionOut]


def student_versions(db: Session, student_id: int, lesson_id: Optional[int] = None) -> List[ClassBoardVersion]:
    q = db.query(ClassBoardVersion).filter(ClassBoardVersion.student_id == student_id, ClassBoardVersion.unpublished_at.is_(None))
    if lesson_id is not None:
        q = q.filter(ClassBoardVersion.lesson_id == lesson_id)
    return q.order_by(ClassBoardVersion.published_at.desc(), ClassBoardVersion.id).all()


def own_student(student_id: int, current: Student) -> None:
    if current.id != student_id:
        raise HTTPException(status_code=404, detail="판서를 찾을 수 없어요.")


@router.get("/students/{student_id}/class-boards", response_model=List[StudentBoardLesson])
def student_boards(student_id: int, lesson_id: Optional[int] = None, current: Student = Depends(current_v2_student),
                   db: Session = Depends(get_db)):
    """공개된 내 판서만, 수업별로."""
    own_student(student_id, current)
    groups: Dict[Any, StudentBoardLesson] = {}
    for v in student_versions(db, student_id, lesson_id):
        key = v.lesson_id or f"s{v.session_id}"
        if key not in groups:
            lesson = db.query(Lesson).filter(Lesson.id == v.lesson_id).first() if v.lesson_id else None
            d = kst_date(lesson.starts_at if lesson else v.published_at)
            groups[key] = StudentBoardLesson(lesson_id=v.lesson_id, date=f"{d.year}-{d.month:02d}-{d.day:02d}",
                                             title=lesson.title if lesson else "수업 자료", versions=[])
        groups[key].versions.append(version_out(db, v))
    return sorted(groups.values(), key=lambda g: g.date or "", reverse=True)


def student_version_or_404(db: Session, student_id: int, version_id: int) -> ClassBoardVersion:
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id, ClassBoardVersion.student_id == student_id,
                                           ClassBoardVersion.unpublished_at.is_(None)).first()
    if v is None:
        raise HTTPException(status_code=404, detail="판서를 찾을 수 없어요.")
    return v


@router.get("/students/{student_id}/class-boards/{version_id}")
def student_board(student_id: int, version_id: int, current: Student = Depends(current_v2_student), db: Session = Depends(get_db)):
    own_student(student_id, current)
    v = student_version_or_404(db, student_id, version_id)
    ctype = db.query(ClassFile.content_type).filter(ClassFile.id == v.base_file_id).scalar() if v.base_file_id else None
    return {"version": version_out(db, v).model_dump(mode="json"), "snapshot": jload(v.snapshot, {}),
            "has_base": bool(v.base_file_id), "base_content_type": ctype}


@router.get("/students/{student_id}/class-boards/{version_id}/base")
def student_board_base(student_id: int, version_id: int, current: Student = Depends(current_v2_student), db: Session = Depends(get_db)):
    own_student(student_id, current)
    v = student_version_or_404(db, student_id, version_id)
    if not v.base_file_id:
        raise HTTPException(status_code=404, detail="원본이 없는 판서예요.")
    cf = db.query(ClassFile).filter(ClassFile.id == v.base_file_id, ClassFile.student_id == student_id).first()
    if cf is None:
        raise HTTPException(status_code=404, detail="판서를 찾을 수 없어요.")
    return file_response(db.query(ClassFile.data).filter(ClassFile.id == cf.id).scalar(), cf.content_type, cf.file_name)


# ---------------------------------------------------------------- 관리자: 수업 자료 탭 (2.3.1)
# CLASS에 들어가지 않고 학생 한 명의 판서를 수업 날짜별로 보고 공개·재공개·공개 취소해요.
# 공개 규칙·스냅샷은 CLASS 마무리와 같아요 (publish_board_version). 아무것도 자동으로 공개하지 않아요.


class AdminBoardItem(BaseModel):
    board_id: int
    title: str
    page_count: int
    has_base: bool
    state: Literal["unpublished", "published", "changed"]
    written_here: bool  # 이 수업에서 필기했어요
    continued_later: bool  # 같은 판서를 다음 수업에서 이어 썼어요 (지금 판서에는 그 필기도 들어 있어요)
    live_version: Optional[VersionOut]
    cancelled_version: Optional[VersionOut]  # 공개 취소한 판본 (다시 공개 가능)
    versions: List[VersionOut]


class AdminBoardLesson(BaseModel):
    session_id: int
    session_status: str
    lesson_id: Optional[int]
    lesson_title: Optional[str]
    date: str
    items: List[AdminBoardItem]


class AdminPublishItem(BaseModel):
    session_id: int
    board_id: int
    title: Optional[str] = None


class AdminPublishIn(BaseModel):
    items: List[AdminPublishItem] = Field(default_factory=list, max_length=100)


class AdminPublishOut(BaseModel):
    message: str
    version_ids: List[int]


class PendingStudent(BaseModel):
    student_id: int
    student_name: str
    count: int
    oldest_date: str


class PendingOut(BaseModel):
    total: int
    students: List[PendingStudent]


def ymd_kst(dt) -> str:
    k = kst_date(dt)
    return f"{k.year}-{k.month:02d}-{k.day:02d}"


def session_board_ids(db: Session, s: ClassSession) -> List[int]:
    """그 수업의 판서: 그 수업에서 만든 판서 + 그 수업에서 필기한 판서 + 그 수업에서 공개한 판서.
    지난 수업에서 넘어와 펼치기만 한 자료는 넣지 않아요 (그 판서는 쓴 수업 쪽에 있어요).
    같은 판서를 여러 수업에서 이어 쓰면 마지막으로 쓴 수업에 나와요 (필기 기록은 페이지마다 마지막 수업만 남아요)."""
    ids: List[int] = []
    for q in (db.query(ClassBoard.id).filter(ClassBoard.created_session_id == s.id),
              db.query(ClassBoardPage.board_id).filter(ClassBoardPage.session_id == s.id),
              db.query(ClassBoardVersion.board_id).filter(ClassBoardVersion.session_id == s.id)):
        for (bid,) in q.distinct().order_by(q.column_descriptions[0]["expr"]).all():
            if bid not in ids:
                ids.append(bid)
    return ids


def admin_board_item(db: Session, s: ClassSession, b: ClassBoard, later_sessions: set) -> AdminBoardItem:
    vs = (db.query(ClassBoardVersion).filter(ClassBoardVersion.board_id == b.id, ClassBoardVersion.session_id == s.id)
          .order_by(ClassBoardVersion.version_no.desc()).all())
    live = next((v for v in vs if v.unpublished_at is None), None)
    cancelled = next((v for v in vs if v.unpublished_at is not None and v.replaced_by is None), None) if live is None else None
    written = db.query(ClassBoardPage.id).filter(ClassBoardPage.board_id == b.id, ClassBoardPage.session_id == s.id).first() is not None
    continued = b.last_session_id is not None and b.last_session_id in later_sessions
    if live is None:
        state = "unpublished"
    elif continued:
        state = "published"  # 공개본은 이 수업 기준으로 얼어 있어요. 이후 수업의 필기는 그 수업에서 따로 공개해요.
    else:
        state = "published" if jdump(snapshot_of(db, b)) == live.snapshot else "changed"
    return AdminBoardItem(board_id=b.id, title=b.title, page_count=visible_pages(jload(b.layout, [])), has_base=bool(b.base_file_id),
                          state=state, written_here=written, continued_later=continued,
                          live_version=version_out(db, live) if live else None,
                          cancelled_version=version_out(db, cancelled) if cancelled else None,
                          versions=[version_out(db, v) for v in vs])


def admin_board_lessons(db: Session, student_id: int, lesson_id: Optional[int] = None) -> List[AdminBoardLesson]:
    sessions = (db.query(ClassSession).filter(ClassSession.student_id == student_id)
                .order_by(ClassSession.started_at, ClassSession.id).all())
    out: List[AdminBoardLesson] = []
    for i, s in enumerate(sessions):
        if lesson_id is not None and s.lesson_id != lesson_id:
            continue
        later = {x.id for x in sessions[i + 1:]}
        lesson = db.query(Lesson).filter(Lesson.id == s.lesson_id).first() if s.lesson_id else None
        items = []
        for bid in session_board_ids(db, s):
            b = db.query(ClassBoard).filter(ClassBoard.id == bid, ClassBoard.student_id == student_id).first()
            if b is not None:
                items.append(admin_board_item(db, s, b, later))
        if not items:
            continue
        out.append(AdminBoardLesson(session_id=s.id, session_status=s.status, lesson_id=s.lesson_id,
                                    lesson_title=lesson.title if lesson else None,
                                    date=ymd_kst(lesson.starts_at if lesson else s.started_at), items=items))
    out.sort(key=lambda g: (g.date, g.session_id), reverse=True)
    return out


@router.get("/admin/students/{student_id}/class-boards", response_model=List[AdminBoardLesson])
def admin_student_boards(student_id: int, lesson_id: Optional[int] = None, _admin=Depends(require_admin), db: Session = Depends(get_db)):
    """학생 한 명의 판서 전체 (미공개 포함), 수업 날짜별 — 최근 수업이 위."""
    if db.query(Student.id).filter(Student.id == student_id).first() is None:
        raise HTTPException(status_code=404, detail="학생을 찾을 수 없어요.")
    return admin_board_lessons(db, student_id, lesson_id)


@router.get("/admin/class-boards/pending", response_model=PendingOut)
def admin_pending_boards(_admin=Depends(require_admin), db: Session = Depends(get_db)):
    """관리자 홈 안내: 끝난 수업에서 필기했는데 아직 공개하지 않은 판서 (학생별 개수)."""
    per: Dict[int, PendingStudent] = {}
    student_ids = [sid for (sid,) in db.query(ClassSession.student_id).distinct().all()]
    for sid in student_ids:
        for g in admin_board_lessons(db, sid):
            if g.session_status == "live":
                continue
            n = sum(1 for it in g.items if it.state == "unpublished" and it.written_here and it.cancelled_version is None)
            if not n:
                continue
            if sid not in per:
                name = db.query(Student.name).filter(Student.id == sid).scalar() or ""
                per[sid] = PendingStudent(student_id=sid, student_name=name, count=0, oldest_date=g.date)
            per[sid].count += n
            per[sid].oldest_date = min(per[sid].oldest_date, g.date)
    students = sorted(per.values(), key=lambda p: (p.oldest_date, p.student_name))
    return PendingOut(total=sum(p.count for p in students), students=students)


def admin_board_or_404(db: Session, board_id: int) -> ClassBoard:
    b = db.query(ClassBoard).filter(ClassBoard.id == board_id).first()
    if b is None:
        raise HTTPException(status_code=404, detail="판서를 찾을 수 없어요.")
    return b


def admin_version_or_404(db: Session, board_id: int, version_id: int) -> ClassBoardVersion:
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id, ClassBoardVersion.board_id == board_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="공개본을 찾을 수 없어요.")
    return v


@router.get("/admin/class-boards/{board_id}/preview")
def admin_board_preview(board_id: int, version_id: Optional[int] = None, _admin=Depends(require_admin), db: Session = Depends(get_db)):
    """미리보기: 지금 판서(기본) 또는 공개한 판본 하나. 보기 전용."""
    b = admin_board_or_404(db, board_id)
    if version_id is not None:
        v = admin_version_or_404(db, board_id, version_id)
        base_id, snap, title = v.base_file_id, jload(v.snapshot, {}), v.title
        version = version_out(db, v).model_dump(mode="json")
    else:
        base_id, snap, title, version = b.base_file_id, snapshot_of(db, b), b.title, None
    ctype = db.query(ClassFile.content_type).filter(ClassFile.id == base_id).scalar() if base_id else None
    return {"board_id": b.id, "student_id": b.student_id, "title": title, "version": version, "snapshot": snap,
            "has_base": bool(base_id), "base_content_type": ctype}


@router.get("/admin/class-boards/{board_id}/base")
def admin_board_base(board_id: int, version_id: Optional[int] = None, _admin=Depends(require_admin), db: Session = Depends(get_db)):
    b = admin_board_or_404(db, board_id)
    base_id = admin_version_or_404(db, board_id, version_id).base_file_id if version_id is not None else b.base_file_id
    if not base_id:
        raise HTTPException(status_code=404, detail="원본이 없는 판서예요.")
    cf = db.query(ClassFile).filter(ClassFile.id == base_id, ClassFile.student_id == b.student_id).first()
    if cf is None:
        raise HTTPException(status_code=404, detail="판서를 찾을 수 없어요.")
    return file_response(db.query(ClassFile.data).filter(ClassFile.id == cf.id).scalar(), cf.content_type, cf.file_name)


@router.post("/admin/class-boards/publish", response_model=AdminPublishOut)
def admin_publish_boards(payload: AdminPublishIn, _admin=Depends(require_admin), db: Session = Depends(get_db)):
    """고른 판서만 지금 상태로 공개 (한 번에 여러 개). 진행 중인 수업은 CLASS 마무리에서 공개해요.
    수업 모드 상태(마무리 여부)는 바꾸지 않아요."""
    if not payload.items:
        raise HTTPException(status_code=422, detail="공개할 판서를 골라 주세요.")
    now = now_utc()
    created: List[int] = []
    seen = set()
    try:
        for it in payload.items:
            if (it.session_id, it.board_id) in seen:
                continue
            seen.add((it.session_id, it.board_id))
            s = db.query(ClassSession).filter(ClassSession.id == it.session_id).first()
            if s is None:
                raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
            if s.status == "live":
                raise HTTPException(status_code=409, detail="아직 진행 중인 수업이에요. 수업을 끝낸 뒤 공개해 주세요.")
            b = board_of_student(db, s.student_id, it.board_id)  # 다른 학생 판서면 404
            if b.id not in session_board_ids(db, s):
                raise HTTPException(status_code=404, detail="이 수업에서 쓴 판서가 아니에요.")
            created.append(publish_board_version(db, s, b, it.title, now).id)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        raise HTTPException(status_code=500, detail=f"공개하다 문제가 생겼어요 ({type(exc).__name__}). 아무것도 바뀌지 않았어요.")
    return AdminPublishOut(message=f"판서 {len(created)}개를 학생 성장 기록(판서 모아보기)에 올렸어요.", version_ids=created)


@router.post("/admin/class-board-versions/{version_id}/unpublish", response_model=VersionOut)
def admin_unpublish_version(version_id: int, _admin=Depends(require_admin), db: Session = Depends(get_db)):
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="공개본을 찾을 수 없어요.")
    if v.unpublished_at is None:
        v.unpublished_at = now_utc()
        db.commit()
    return version_out(db, v)


@router.post("/admin/class-board-versions/{version_id}/republish", response_model=VersionOut)
def admin_republish_version(version_id: int, _admin=Depends(require_admin), db: Session = Depends(get_db)):
    """공개 취소한 판본을 그대로 다시 공개 (같은 스냅샷)."""
    v = db.query(ClassBoardVersion).filter(ClassBoardVersion.id == version_id).first()
    if v is None:
        raise HTTPException(status_code=404, detail="공개본을 찾을 수 없어요.")
    if v.replaced_by is not None:
        raise HTTPException(status_code=409, detail="더 새 공개본이 있어요.")
    live = (db.query(ClassBoardVersion.id).filter(ClassBoardVersion.board_id == v.board_id, ClassBoardVersion.session_id == v.session_id,
                                                  ClassBoardVersion.id != v.id, ClassBoardVersion.unpublished_at.is_(None)).first())
    if live is not None:
        raise HTTPException(status_code=409, detail="이 수업에 이미 공개된 다른 판본이 있어요. 그 판본을 먼저 공개 취소해 주세요.")
    if v.unpublished_at is not None:
        v.unpublished_at = None
        db.commit()
    return version_out(db, v)
