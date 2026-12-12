"""AIMON 2.0 — 시험일 관리 and the student home D-DAY card (/v2/...).

Reuses ``math_v2_exams`` (the 2.0 exam-date table) and adds ``kind`` and ``end_date`` to it, so
dates the teacher already entered keep working: a row without a kind counts as 내신.
"""

from datetime import date
from datetime import date as Day  # field names below shadow `date`
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from ..orm import Session

from .database import get_db
from .models import Student
from .models_plus import StudentPref
from .models_v2 import Exam
from .v2 import KST, get_student_or_404, now_utc

router = APIRouter(prefix="/v2", tags=["v2-dday"])

Kind = Literal["naesin", "suneung", "mock", "etc"]
Mode = Literal["both", "naesin", "suneung", "hide"]
KIND_LABEL = {"naesin": "내신", "suneung": "수능", "mock": "모의고사", "etc": "기타"}


def today_kst() -> date:
    return now_utc().astimezone(KST).date()


def kind_of(e: Exam) -> str:
    return e.kind or "naesin"


def last_day(e: Exam) -> date:
    return e.end_date or e.date


class ExamDateOut(BaseModel):
    id: int
    student_id: int
    title: str
    kind: str
    kind_label: str
    date: date
    end_date: Optional[date]
    memo: Optional[str]
    days_left: int  # 0 on the first day, negative once it started
    phase: Literal["before", "during", "over"]
    day_no: Optional[int]  # 시험 n일째 while it runs
    days_total: int


def exam_out(e: Exam, today: date) -> ExamDateOut:
    end = last_day(e)
    if today < e.date:
        phase, day_no = "before", None
    elif today <= end:
        phase, day_no = "during", (today - e.date).days + 1
    else:
        phase, day_no = "over", None
    return ExamDateOut(
        id=e.id,
        student_id=e.student_id,
        title=e.title,
        kind=kind_of(e),
        kind_label=KIND_LABEL.get(kind_of(e), "기타"),
        date=e.date,
        end_date=e.end_date,
        memo=e.memo,
        days_left=(e.date - today).days,
        phase=phase,
        day_no=day_no,
        days_total=(end - e.date).days + 1,
    )


def nearest(exams: List[Exam], kinds: set, today: date) -> Optional[Exam]:
    """The exam that is running now, or else the next one. Finished exams drop out."""
    live = [e for e in exams if kind_of(e) in kinds and last_day(e) >= today]
    live.sort(key=lambda e: (e.date, e.id))
    return live[0] if live else None


def get_mode(db: Session, student_id: int) -> str:
    pref = db.query(StudentPref).filter(StudentPref.student_id == student_id).first()
    return pref.dday_mode if pref else "both"


# ---------------------------------------------------------------- student


class DdayOut(BaseModel):
    mode: str
    today: date
    naesin: Optional[ExamDateOut]
    suneung: Optional[ExamDateOut]
    after: List[ExamDateOut]  # the next few 내신 after the one shown, so the switch-over is visible


@router.get("/students/{student_id}/dday", response_model=DdayOut)
def student_dday(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    today = today_kst()
    exams = db.query(Exam).filter(Exam.student_id == student_id).all()
    naesin = nearest(exams, {"naesin"}, today)
    suneung = nearest(exams, {"suneung"}, today)
    later = sorted(
        [e for e in exams if kind_of(e) == "naesin" and last_day(e) >= today and (naesin is None or e.id != naesin.id)],
        key=lambda e: e.date,
    )[:3]
    return DdayOut(
        mode=get_mode(db, student_id),
        today=today,
        naesin=exam_out(naesin, today) if naesin else None,
        suneung=exam_out(suneung, today) if suneung else None,
        after=[exam_out(e, today) for e in later],
    )


class ModeIn(BaseModel):
    mode: Mode


@router.put("/students/{student_id}/dday-mode", response_model=DdayOut)
def student_set_mode(student_id: int, payload: ModeIn, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    pref = db.query(StudentPref).filter(StudentPref.student_id == student_id).first()
    if pref is None:
        pref = StudentPref(student_id=student_id)
        db.add(pref)
    pref.dday_mode = payload.mode
    db.commit()
    return student_dday(student_id, db)


# ---------------------------------------------------------------- teacher


@router.get("/admin/exam-dates", response_model=List[ExamDateOut])
def admin_exam_dates(student_id: Optional[int] = None, include_past: bool = False, db: Session = Depends(get_db)):
    today = today_kst()
    q = db.query(Exam)
    if student_id is not None:
        q = q.filter(Exam.student_id == student_id)
    rows = [exam_out(e, today) for e in q.order_by(Exam.date, Exam.id).all()]
    if not include_past:
        rows = [r for r in rows if r.phase != "over"]
    return rows


class ExamDateIn(BaseModel):
    student_id: int
    title: str
    kind: Kind = "naesin"
    date: Day
    end_date: Optional[Day] = None
    memo: Optional[str] = None


def validate(payload) -> None:
    if not (payload.title or "").strip():
        raise HTTPException(status_code=422, detail="시험 이름을 적어 주세요.")
    if payload.end_date is not None and payload.end_date < payload.date:
        raise HTTPException(status_code=422, detail="끝나는 날은 시작하는 날과 같거나 뒤여야 해요.")
    if payload.end_date is not None and (payload.end_date - payload.date).days > 14:
        raise HTTPException(status_code=422, detail="시험 기간은 2주까지 정할 수 있어요.")


@router.post("/admin/exam-dates", response_model=ExamDateOut, status_code=201)
def admin_add_exam_date(payload: ExamDateIn, db: Session = Depends(get_db)):
    get_student_or_404(db, payload.student_id)
    validate(payload)
    e = Exam(
        student_id=payload.student_id,
        title=payload.title.strip(),
        kind=payload.kind,
        date=payload.date,
        end_date=payload.end_date if payload.end_date and payload.end_date != payload.date else None,
        memo=(payload.memo or "").strip() or None,
    )
    db.add(e)
    db.commit()
    return exam_out(e, today_kst())


class ExamDatePatch(BaseModel):
    title: Optional[str] = None
    kind: Optional[Kind] = None
    date: Optional[Day] = None
    end_date: Optional[Day] = None
    memo: Optional[str] = None


@router.patch("/admin/exam-dates/{exam_id}", response_model=ExamDateOut)
def admin_update_exam_date(exam_id: int, payload: ExamDatePatch, db: Session = Depends(get_db)):
    e = db.query(Exam).filter(Exam.id == exam_id).first()
    if e is None:
        raise HTTPException(status_code=404, detail="시험일을 찾을 수 없어요.")
    data = payload.model_dump(exclude_unset=True)
    if "title" in data:
        data["title"] = (data["title"] or "").strip()
    if "memo" in data:
        data["memo"] = (data["memo"] or "").strip() or None
    for k, v in data.items():
        setattr(e, k, v)
    validate(e)
    if e.end_date == e.date:
        e.end_date = None
    db.commit()
    return exam_out(e, today_kst())


@router.delete("/admin/exam-dates/{exam_id}", status_code=204)
def admin_delete_exam_date(exam_id: int, db: Session = Depends(get_db)):
    e = db.query(Exam).filter(Exam.id == exam_id).first()
    if e is None:
        raise HTTPException(status_code=404, detail="시험일을 찾을 수 없어요.")
    db.delete(e)
    db.commit()
    return Response(status_code=204)


class SuneungIn(BaseModel):
    date: date
    title: str = "대학수학능력시험"
    student_ids: Optional[List[int]] = None  # empty = every student


class BulkOut(BaseModel):
    added: int
    skipped: int


@router.post("/admin/exam-dates/suneung", response_model=BulkOut)
def admin_bulk_suneung(payload: SuneungIn, db: Session = Depends(get_db)):
    """수능 is the same day for everyone: add it to every chosen student who doesn't have it yet."""
    ids = payload.student_ids or [s.id for s in db.query(Student).all()]
    added = skipped = 0
    for sid in ids:
        get_student_or_404(db, sid)
        exists = (
            db.query(Exam)
            .filter(Exam.student_id == sid, Exam.date == payload.date, Exam.kind == "suneung")
            .first()
        )
        if exists:
            skipped += 1
            continue
        db.add(Exam(student_id=sid, title=payload.title.strip() or "대학수학능력시험", kind="suneung", date=payload.date))
        added += 1
    db.commit()
    return BulkOut(added=added, skipped=skipped)
