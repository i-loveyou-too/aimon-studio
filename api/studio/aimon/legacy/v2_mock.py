"""AIMON 2.0 — 모의고사 (/v2/...).

Flow: the teacher registers a paper (문항·정답·배점·단원·등급컷), hands it out as homework,
the student submits answers / a score / photos and an 오답노트, the teacher checks and confirms
the score, and a separate approval shares it with the student and the parent report.

Scores are always computed from the stored answers at read time, so fixing a wrong answer key
re-grades everything that is not confirmed yet. A confirmed score is frozen in ``final_score``.
"""

import json
import re
from collections import defaultdict
from datetime import date, datetime
from typing import Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel
from ..orm import func
from ..orm import Session, selectinload
from urllib.parse import quote

from .database import get_db
from .models import Student
from .models_mock import MockAttempt, MockExam, MockFile, MockHistory, MockNote, MockQuestion, MockTask
from .models_v2 import Assignment
from .models_textbook import AssignmentTextbook
from .v2 import (
    KST,
    MAX_FILE_BYTES,
    MAX_FILES,
    AssignmentOut,
    assignment_out,
    aware,
    get_assignment_or_404,
    get_student_or_404,
    kst_date,
    now_utc,
    to_utc,
)

router = APIRouter(prefix="/v2", tags=["v2-mock"])

CAUSES = {
    "concept": "개념 부족",
    "calc": "계산 실수",
    "reading": "조건 해석",
    "time": "시간 부족",
    "etc": "기타",
}
KINDS = {"official": "평가원·교육청·수능", "private": "사설 모의고사", "class": "수업용 실전 모의고사"}
RESULT_MODES = ("answers", "score", "files")
SMALL_GROUP = 3  # below this many students, our own 정답률 is too noisy to call a difficulty


# ---------------------------------------------------------------- pure helpers


CIRCLED = {"①": "1", "②": "2", "③": "3", "④": "4", "⑤": "5"}


def norm_answer(value: Optional[str]) -> str:
    """'③' -> '3', ' 007 ' -> '7', '1/2' stays. Empty means unanswered."""
    if value is None:
        return ""
    v = str(value).strip().replace(" ", "")
    v = CIRCLED.get(v, v)
    if re.fullmatch(r"-?\d+", v):
        v = str(int(v))
    return v


def parse_answers(raw: Optional[str]) -> Dict[int, str]:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except ValueError:
        return {}
    out = {}
    for k, v in data.items():
        try:
            n = int(k)
        except (TypeError, ValueError):
            continue
        a = norm_answer(v)
        if a:
            out[n] = a
    return out


def parse_cuts(raw: Optional[str]) -> List[Optional[int]]:
    """"84,76,,58" → [84, 76, None, 58]: position is the 등급, a blank is a 등급컷 nobody knows."""
    if not raw:
        return []
    out: List[Optional[int]] = []
    for x in raw.split(","):
        x = x.strip()
        out.append(int(x) if x.isdigit() else None)
    while out and out[-1] is None:
        out.pop()
    return out


def cuts_text(cuts: List[Optional[int]]) -> Optional[str]:
    vals = list(cuts or [])[:8]
    while vals and vals[-1] is None:
        vals.pop()
    return ",".join("" if c is None else str(c) for c in vals)[:80] or None


def parse_items(raw: Optional[str]) -> List[int]:
    out = []
    for x in (raw or "").replace(" ", "").split(","):
        if x.isdigit():
            out.append(int(x))
    return sorted(set(out))


def grade_for(score: Optional[int], cuts: List[Optional[int]]) -> Optional[int]:
    """cuts[i] is the lowest raw score for grade i+1; None where that 등급컷 is not known.

    A grade is given only when it is certain: the score reaches grade g's cut and grade g-1's cut
    is known (so it is below it). Below a full set of 8 is grade 9. Otherwise None (모름)."""
    if score is None or not cuts or all(c is None for c in cuts):
        return None
    for i, cut in enumerate(cuts):
        if cut is None:
            continue
        if score >= cut:
            return i + 1 if i == 0 or cuts[i - 1] is not None else None
    return 9 if len(cuts) == 8 and cuts[7] is not None else None


def difficulty_label(rate: Optional[int]) -> Optional[str]:
    if rate is None:
        return None
    if rate >= 80:
        return "쉬움"
    if rate >= 50:
        return "보통"
    if rate >= 25:
        return "어려움"
    return "매우 어려움"


def unit_key(unit: Optional[str]) -> str:
    return re.sub(r"\s+", "", (unit or "")).lower()


def taken_at(a: MockAttempt) -> Optional[datetime]:
    return aware(a.result_submitted_at) or aware(a.confirmed_at)


# ---------------------------------------------------------------- grading


class Mark(BaseModel):
    no: int
    form: str
    points: int
    area: Optional[str]
    unit: Optional[str]
    mine: Optional[str]
    correct: Optional[bool]  # None when only a quick score was entered


class Graded(BaseModel):
    detailed: bool
    marks: List[Mark]
    auto_score: Optional[int]  # None when some graded question has no 배점 (then use correct_count)
    total: int
    blanks: int
    wrong: List[int]
    scored: bool = True  # every graded question has a known 배점
    correct_count: int = 0
    graded_count: int = 0  # questions with a verified answer
    unverified: List[int] = []  # 정답 확인 필요 — left out of grading


def gradable(q: MockQuestion) -> bool:
    """Only a verified, non-empty answer on a choice/short question is used for auto grading."""
    return (
        (getattr(q, "answer_status", None) or "verified") == "verified"
        and q.form in ("choice", "short")
        and bool(norm_answer(q.answer))
    )


def points_known(q: MockQuestion) -> bool:
    known = getattr(q, "points_known", None)
    return (known is None or bool(known)) and (q.points or 0) > 0


def parse_nos(raw: Optional[str]) -> List[int]:
    return sorted({int(x) for x in re.findall(r"\d+", raw or "")})


def grade_attempt(exam: MockExam, attempt: MockAttempt) -> Graded:
    answers = parse_answers(attempt.answers)
    recorded = getattr(attempt, "recorded_wrong", None)
    recorded_wrong = set(parse_nos(recorded)) if recorded is not None else None
    detailed = bool(answers) or recorded_wrong is not None
    marks = []
    got = 0
    wrong = []
    blanks = 0
    correct_count = 0
    graded_count = 0
    unverified = []
    scored = True
    for q in exam.questions:
        mine = answers.get(q.no)
        correct = None
        if recorded_wrong is not None:
            # 성적만 기록: the teacher typed the wrong numbers, there is no answer key.
            correct = q.no not in recorded_wrong
        elif detailed and gradable(q):
            correct = mine is not None and mine == norm_answer(q.answer)
            if mine is None:
                blanks += 1
        elif detailed:
            unverified.append(q.no)
        if correct is not None:
            graded_count += 1
            if not points_known(q):
                scored = False
            if correct:
                correct_count += 1
                got += q.points or 0
            else:
                wrong.append(q.no)
        marks.append(Mark(no=q.no, form=q.form, points=q.points or 0, area=q.area, unit=q.unit, mine=mine, correct=correct))
    return Graded(
        detailed=detailed,
        marks=marks,
        auto_score=got if detailed and scored and recorded_wrong is None else None,
        total=sum(q.points or 0 for q in exam.questions if points_known(q)),
        blanks=blanks,
        wrong=wrong,
        scored=scored and all(points_known(q) for q in exam.questions),
        correct_count=correct_count,
        graded_count=graded_count,
        unverified=unverified,
    )


def current_score(attempt: MockAttempt, g: Graded) -> Optional[int]:
    if attempt.status == "confirmed" and attempt.final_score is not None:
        return attempt.final_score
    if g.detailed and g.auto_score is not None:
        return g.auto_score
    return attempt.reported_score


def current_grade(attempt: MockAttempt, exam: MockExam, score: Optional[int]) -> Optional[int]:
    if attempt.status == "confirmed" and attempt.final_grade is not None:
        return attempt.final_grade
    return grade_for(score, parse_cuts(exam.grade_cuts)) or attempt.reported_grade


# ---------------------------------------------------------------- difficulty (보완 1)


class QuestionStat(BaseModel):
    no: int
    rate: Optional[int]  # % correct used for the label
    basis: Optional[str]  # "우리 학생 4명" | "공식 정답률"
    own_rate: Optional[int]
    own_n: int
    public_rate: Optional[int]
    difficulty: Optional[str]


class ExamStats(BaseModel):
    takers: int  # students who handed in a result
    detailed_takers: int
    average: Optional[float]
    questions: List[QuestionStat]


def exam_stats(db: Session, exam: MockExam) -> ExamStats:
    attempts = (
        db.query(MockAttempt)
        .filter(MockAttempt.exam_id == exam.id)
        .filter((MockAttempt.result_submitted_at.isnot(None)) | (MockAttempt.status == "confirmed"))
        .all()
    )
    right = defaultdict(int)
    seen = defaultdict(int)
    scores = []
    detailed = 0
    for a in attempts:
        g = grade_attempt(exam, a)
        s = current_score(a, g)
        if s is not None:
            scores.append(s)
        if not g.detailed:
            continue
        detailed += 1
        for m in g.marks:
            if m.correct is None:
                continue
            seen[m.no] += 1
            if m.correct:
                right[m.no] += 1
    stats = []
    for q in exam.questions:
        n = seen[q.no]
        own = round(right[q.no] / n * 100) if n else None
        if n >= SMALL_GROUP:
            rate, basis = own, f"우리 학생 {n}명"
        elif q.public_rate is not None:
            rate, basis = q.public_rate, "공식 정답률"
        else:
            # One or two students say nothing about difficulty; keep own_rate for the exam page only.
            rate, basis = None, None
        stats.append(
            QuestionStat(
                no=q.no,
                rate=rate,
                basis=basis,
                own_rate=own,
                own_n=n,
                public_rate=q.public_rate,
                difficulty=difficulty_label(rate),
            )
        )
    return ExamStats(
        takers=len(attempts),
        detailed_takers=detailed,
        average=round(sum(scores) / len(scores), 1) if len(scores) >= 2 else None,
        questions=stats,
    )


# ---------------------------------------------------------------- schemas


class FileOut(BaseModel):
    id: int
    purpose: str
    file_name: str
    content_type: str
    size: int
    created_at: datetime
    submitted_at: Optional[datetime] = None
    submitted_by: str = "student"


def file_out(f: MockFile) -> FileOut:
    return FileOut(
        id=f.id, purpose=f.purpose, file_name=f.file_name, content_type=f.content_type, size=f.size,
        created_at=aware(f.created_at), submitted_at=aware(f.submitted_at), submitted_by=f.submitted_by
    )


class QuestionIO(BaseModel):
    no: int
    answer: str = ""
    form: Literal["choice", "short", "essay"] = "choice"
    points: Optional[int] = 3  # None = 배점 모름
    area: Optional[str] = None
    unit: Optional[str] = None
    qtype: Optional[str] = None
    public_rate: Optional[int] = None
    answer_status: Literal["verified", "unverified"] = "verified"
    big_unit: Optional[str] = None
    concept: Optional[str] = None
    difficulty: Optional[str] = None
    source_note: Optional[str] = None


class ExamRow(BaseModel):
    id: int
    title: str
    held_on: Optional[date]
    kind: str
    kind_label: str
    subject: str
    elective: Optional[str]
    question_count: int
    total_points: int
    has_cuts: bool
    takers: int
    owner_student_id: Optional[int] = None  # 개인 맞춤 시험지
    owner_name: Optional[str] = None
    source: Optional[str] = None
    record_only: bool = False
    scored: bool = True
    unverified_count: int = 0


class ExamDetail(ExamRow):
    grade_cuts: List[Optional[int]]
    memo: Optional[str]
    questions: List[QuestionIO]
    files: List[FileOut]
    stats: ExamStats


class NoteOut(BaseModel):
    no: int
    cause: Optional[str]
    cause_label: Optional[str]
    first_try: Optional[str]
    error_point: Optional[str]
    right_way: Optional[str]
    retry: Optional[str]
    teacher_check: Optional[str]
    updated_at: Optional[datetime]


def note_out(n: MockNote) -> NoteOut:
    return NoteOut(
        no=n.no,
        cause=n.cause,
        cause_label=CAUSES.get(n.cause or ""),
        first_try=n.first_try,
        error_point=n.error_point,
        right_way=n.right_way,
        retry=n.retry,
        teacher_check=n.teacher_check,
        updated_at=aware(n.updated_at),
    )


class TaskOut(BaseModel):
    result_modes: List[str]
    note_mode: str
    note_scope: str
    note_items: List[int]
    result_due_at: datetime
    note_due_at: Optional[datetime]


def task_out(t: MockTask) -> TaskOut:
    return TaskOut(
        result_modes=[m for m in t.result_modes.split(",") if m],
        note_mode=t.note_mode,
        note_scope=t.note_scope,
        note_items=parse_items(t.note_items),
        result_due_at=aware(t.result_due_at),
        note_due_at=aware(t.note_due_at),
    )


class Similar(BaseModel):
    question_id: int
    exam_id: int
    exam_title: str
    no: int
    points: int
    unit: Optional[str]
    rate: Optional[int]
    difficulty: Optional[str]
    paper_file_id: Optional[int]


class AreaRow(BaseModel):
    area: str
    got: int
    total: int
    correct: int = 0
    count: int = 0


class PointsRow(BaseModel):
    points: int
    correct: int
    count: int


class WrongRow(BaseModel):
    no: int
    points: int
    area: Optional[str]
    unit: Optional[str]
    mine: Optional[str]
    rate: Optional[int]
    basis: Optional[str]
    difficulty: Optional[str]
    cause: Optional[str]
    cause_label: Optional[str]


class ResultOut(BaseModel):
    attempt_id: int
    exam_id: int
    exam_title: str
    taken_on: Optional[date]
    detailed: bool
    score: Optional[int]
    total: int
    grade: Optional[int]
    percentile: Optional[int]
    std_score: Optional[int]
    minutes: Optional[int]
    average: Optional[float]  # exam average across our students, when 2+ took it
    takers: int
    prev_score: Optional[int]  # same student's previous confirmed attempt
    prev_title: Optional[str]
    areas: List[AreaRow]
    by_points: List[PointsRow]
    wrong: List[WrongRow]
    teacher_note: Optional[str]
    scored: bool = True  # false: show 정답 개수·정답률 instead of 점수
    correct_count: int = 0
    graded_count: int = 0
    unverified_count: int = 0


def result_view(db: Session, a: MockAttempt, stats: Optional[ExamStats] = None, shared_only: bool = False) -> ResultOut:
    exam = a.exam
    g = grade_attempt(exam, a)
    stats = stats or exam_stats(db, exam)
    by_no = {s.no: s for s in stats.questions}
    score = current_score(a, g)
    notes = {n.no: n for n in a.notes}

    areas: Dict[str, List[int]] = {}
    pts: Dict[int, List[int]] = {}
    wrong = []
    if g.detailed:
        for m in g.marks:
            if m.correct is None:
                continue
            key = m.area or "기타"
            areas.setdefault(key, [0, 0, 0, 0])
            areas[key][1] += m.points
            areas[key][3] += 1
            if m.points:
                pts.setdefault(m.points, [0, 0])
                pts[m.points][1] += 1
            if m.correct:
                areas[key][0] += m.points
                areas[key][2] += 1
                if m.points:
                    pts[m.points][0] += 1
            else:
                st = by_no.get(m.no)
                n = notes.get(m.no)
                wrong.append(
                    WrongRow(
                        no=m.no,
                        points=m.points,
                        area=m.area,
                        unit=m.unit,
                        mine=m.mine,
                        rate=st.rate if st else None,
                        basis=st.basis if st else None,
                        difficulty=st.difficulty if st else None,
                        cause=n.cause if n else None,
                        cause_label=CAUSES.get(n.cause or "") if n else None,
                    )
                )

    prev_q = db.query(MockAttempt).options(selectinload(MockAttempt.exam).selectinload(MockExam.questions)).filter(
        MockAttempt.student_id == a.student_id, MockAttempt.id != a.id, MockAttempt.status == "confirmed"
    )
    if shared_only:
        prev_q = prev_q.filter(MockAttempt.is_shared.is_(True))
    mine_at = taken_at(a)
    prev = None
    for p in prev_q.all():
        t = taken_at(p)
        if t and mine_at and t < mine_at and (prev is None or t > taken_at(prev)):
            prev = p
    prev_score = current_score(prev, grade_attempt(prev.exam, prev)) if prev else None

    t = taken_at(a)
    return ResultOut(
        attempt_id=a.id,
        exam_id=exam.id,
        exam_title=exam.title,
        taken_on=kst_date(t) if t else None,
        detailed=g.detailed,
        score=score,
        total=g.total,
        grade=current_grade(a, exam, score),
        percentile=a.percentile,
        std_score=a.std_score,
        minutes=a.minutes,
        average=stats.average,
        takers=stats.takers,
        prev_score=prev_score,
        prev_title=prev.exam.title if prev else None,
        areas=[AreaRow(area=k, got=v[0], total=v[1], correct=v[2], count=v[3]) for k, v in areas.items()],
        by_points=[PointsRow(points=k, correct=v[0], count=v[1]) for k, v in sorted(pts.items())],
        wrong=wrong,
        teacher_note=a.teacher_note,
        scored=g.scored,
        correct_count=g.correct_count,
        graded_count=g.graded_count,
        unverified_count=len(g.unverified),
    )


# ---------------------------------------------------------------- similar questions (보완 4)


def similar_for(db: Session, a: MockAttempt, nos: List[int], per: int = 3) -> Dict[int, List[Similar]]:
    """Questions from other registered papers with the same 단원, easiest-to-reach first.

    Skips questions this student already got right in another sitting.
    """
    exam = a.exam
    targets = [q for q in exam.questions if q.no in nos and unit_key(q.unit)]
    if not targets:
        return {}
    keys = {unit_key(q.unit) for q in targets}
    pool = (
        db.query(MockQuestion)
        .join(MockExam, MockQuestion.exam_id == MockExam.id)
        .options(selectinload(MockQuestion.exam))
        .filter(MockQuestion.exam_id != exam.id, MockQuestion.unit.isnot(None))
        .filter((MockExam.owner_student_id.is_(None)) | (MockExam.owner_student_id == a.student_id))
        .filter(MockExam.record_only.isnot(True))
        .all()
    )
    pool = [q for q in pool if unit_key(q.unit) in keys]
    if not pool:
        return {}

    solved = set()
    others = (
        db.query(MockAttempt)
        .options(selectinload(MockAttempt.exam).selectinload(MockExam.questions))
        .filter(MockAttempt.student_id == a.student_id, MockAttempt.id != a.id)
        .all()
    )
    for o in others:
        for m in grade_attempt(o.exam, o).marks:
            if m.correct:
                solved.add((o.exam_id, m.no))

    papers = {
        f.exam_id: f.id
        for f in db.query(MockFile).filter(MockFile.purpose == "paper", MockFile.exam_id.in_({q.exam_id for q in pool})).all()
    }
    stats_cache: Dict[int, Dict[int, QuestionStat]] = {}

    def rate_of(q: MockQuestion) -> Optional[QuestionStat]:
        if q.exam_id not in stats_cache:
            stats_cache[q.exam_id] = {s.no: s for s in exam_stats(db, q.exam).questions}
        return stats_cache[q.exam_id].get(q.no)

    out: Dict[int, List[Similar]] = {}
    for t in targets:
        cands = [q for q in pool if unit_key(q.unit) == unit_key(t.unit) and (q.exam_id, q.no) not in solved]
        cands.sort(key=lambda q: (abs(q.points - t.points), -(q.exam.held_on or date.min).toordinal(), q.no))
        rows = []
        for q in cands[:per]:
            st = rate_of(q)
            rows.append(
                Similar(
                    question_id=q.id,
                    exam_id=q.exam_id,
                    exam_title=q.exam.title,
                    no=q.no,
                    points=q.points,
                    unit=q.unit,
                    rate=st.rate if st else None,
                    difficulty=st.difficulty if st else None,
                    paper_file_id=papers.get(q.exam_id),
                )
            )
        if rows:
            out[t.no] = rows
    return out


# ---------------------------------------------------------------- files


async def read_upload(f: UploadFile) -> Tuple[str, bytes]:
    ctype = (f.content_type or "").lower()
    if ctype != "application/pdf" and not ctype.startswith("image/"):
        raise HTTPException(status_code=415, detail=f"{f.filename}: PDF나 사진만 올릴 수 있어요.")
    data = await f.read()
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=f"{f.filename}: 파일 하나는 20MB까지 올릴 수 있어요.")
    if not data:
        raise HTTPException(status_code=422, detail=f"{f.filename}: 빈 파일이에요.")
    return ctype, data


def file_response(f: MockFile, download: bool = False) -> Response:
    disp = "attachment" if download else "inline"
    return Response(
        content=f.data,
        media_type=f.content_type,
        headers={"Content-Disposition": f"{disp}; filename*=UTF-8''{quote(f.file_name)}"},
    )


@router.get("/students/{student_id}/mock-files/{file_id}")
def student_mock_file(student_id: int, file_id: int, download: bool = False, db: Session = Depends(get_db)):
    """The student session middleware checks that student_id is the signed-in student.

    A student may open: their own uploads, any 시험지 (papers are also recommended as practice),
    and a 해설지 only once they have handed in a result for that exam.
    """
    f = db.query(MockFile).filter(MockFile.id == file_id).first()
    missing = HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    if f is None:
        raise missing
    if f.attempt_id is not None:
        owner = db.query(MockAttempt.student_id).filter(MockAttempt.id == f.attempt_id).scalar()
        if owner != student_id:
            raise missing
    elif f.purpose == "solution":
        a = (
            db.query(MockAttempt)
            .filter(MockAttempt.exam_id == f.exam_id, MockAttempt.student_id == student_id)
            .first()
        )
        if a is None or (a.result_submitted_at is None and a.status != "confirmed"):
            raise missing
    elif f.purpose != "paper":
        raise missing
    if f.exam_id is not None:
        owner = db.query(MockExam.owner_student_id).filter(MockExam.id == f.exam_id).scalar()
        if owner is not None and owner != student_id:
            raise missing
    return file_response(f, download)


@router.get("/admin/mock-files/{file_id}")
def admin_mock_file(file_id: int, db: Session = Depends(get_db)):
    """Teacher downloads are protected by AdminSessionMiddleware."""
    f = db.query(MockFile).filter(MockFile.id == file_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    return file_response(f)


# ---------------------------------------------------------------- exams (teacher)


def get_exam_or_404(db: Session, exam_id: int) -> MockExam:
    exam = db.query(MockExam).options(selectinload(MockExam.questions)).filter(MockExam.id == exam_id).first()
    if exam is None:
        raise HTTPException(status_code=404, detail="시험지를 찾을 수 없어요.")
    return exam


def exam_row(exam: MockExam, takers: int, names: Optional[Dict[int, str]] = None) -> ExamRow:
    owner = getattr(exam, "owner_student_id", None)
    return ExamRow(
        owner_student_id=owner,
        owner_name=(names or {}).get(owner) if owner else None,
        source=getattr(exam, "source", None),
        record_only=bool(getattr(exam, "record_only", False)),
        scored=all(points_known(q) for q in exam.questions),
        unverified_count=sum(1 for q in exam.questions if q.form != "essay" and not gradable(q)),
        id=exam.id,
        title=exam.title,
        held_on=exam.held_on,
        kind=exam.kind,
        kind_label=KINDS.get(exam.kind, exam.kind),
        subject=exam.subject,
        elective=exam.elective,
        question_count=len(exam.questions),
        total_points=sum(q.points or 0 for q in exam.questions if points_known(q)),
        has_cuts=any(c is not None for c in parse_cuts(exam.grade_cuts)),
        takers=takers,
    )


def exam_detail(db: Session, exam: MockExam) -> ExamDetail:
    stats = exam_stats(db, exam)
    files = db.query(MockFile).filter(MockFile.exam_id == exam.id).order_by(MockFile.id).all()
    owner = getattr(exam, "owner_student_id", None)
    names = {owner: db.query(Student.name).filter(Student.id == owner).scalar()} if owner else None
    return ExamDetail(
        **exam_row(exam, stats.takers, names).model_dump(),
        grade_cuts=parse_cuts(exam.grade_cuts),
        memo=exam.memo,
        questions=[
            QuestionIO(
                no=q.no,
                answer=q.answer or "",
                form=q.form if q.form in ("choice", "short", "essay") else "choice",
                points=q.points if points_known(q) else None,
                area=q.area,
                unit=q.unit,
                qtype=q.qtype,
                public_rate=q.public_rate,
                answer_status="verified" if (getattr(q, "answer_status", None) or "verified") == "verified" else "unverified",
                big_unit=getattr(q, "big_unit", None),
                concept=getattr(q, "concept", None),
                difficulty=getattr(q, "difficulty", None),
                source_note=getattr(q, "source_note", None),
            )
            for q in exam.questions
        ],
        files=[file_out(f) for f in files],
        stats=stats,
    )


@router.get("/admin/mock-exams", response_model=List[ExamRow])
def admin_exams(
    q: Optional[str] = None,
    scope: Literal["common", "student", "all"] = "common",
    student_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    """common: 공용 시험지 only. student: that student's 개인 시험지 (and 성적만 기록). all: everything."""
    query = db.query(MockExam).options(selectinload(MockExam.questions))
    if scope == "common":
        query = query.filter(MockExam.owner_student_id.is_(None), MockExam.record_only.isnot(True))
    elif scope == "student":
        if student_id is None:
            raise HTTPException(status_code=422, detail="학생을 골라 주세요.")
        query = query.filter(MockExam.owner_student_id == student_id)
    if q and q.strip():
        query = query.filter(MockExam.title.ilike(f"%{q.strip()}%"))
    exams = query.order_by(MockExam.held_on.desc().nullslast(), MockExam.id.desc()).all()
    counts = dict(
        db.query(MockAttempt.exam_id, func.count(MockAttempt.id))
        .filter(MockAttempt.result_submitted_at.isnot(None))
        .group_by(MockAttempt.exam_id)
        .all()
    )
    names = {s.id: s.name for s in db.query(Student).all()} if scope != "common" else None
    return [exam_row(e, counts.get(e.id, 0), names) for e in exams]


class ExamIn(BaseModel):
    title: str = ""  # 비우면 "제목 없는 시험지"
    held_on: Optional[date] = None
    kind: Literal["official", "private", "class"] = "private"
    subject: str = "수학"
    elective: Optional[str] = None
    grade_cuts: List[Optional[int]] = []  # 아는 등급만, 모르는 칸은 null
    memo: Optional[str] = None
    questions: List[QuestionIO]
    owner_student_id: Optional[int] = None  # 개인 맞춤 시험지
    source: Optional[Literal["manual", "import", "record"]] = None


def validate_exam(payload: ExamIn) -> None:
    """Only what would make the 시험지 wrong is refused. Blanks are fine: no name, no 등급컷,
    no 정답 yet (stays 확인 필요, not auto-graded), no 배점 (counted as 모름)."""
    if not payload.questions:
        raise HTTPException(status_code=422, detail="문항을 하나 이상 넣어 주세요.")
    if len(payload.questions) > 100:
        raise HTTPException(status_code=422, detail="문항은 100개까지 넣을 수 있어요.")
    nos = [q.no for q in payload.questions]
    if len(set(nos)) != len(nos):
        raise HTTPException(status_code=422, detail="같은 문항 번호가 두 번 들어 있어요.")
    for q in payload.questions:
        if q.no < 1:
            raise HTTPException(status_code=422, detail="문항 번호는 1부터예요.")
        ans = norm_answer(q.answer)
        if q.points == 0:
            q.points = None  # 0점 = 배점 모름
        if q.form == "choice" and ans and ans not in {"1", "2", "3", "4", "5"}:
            raise HTTPException(status_code=422, detail=f"{q.no}번은 객관식이라 정답이 1–5 중 하나여야 해요.")
        if q.points is not None and not 1 <= q.points <= 30:
            raise HTTPException(status_code=422, detail=f"{q.no}번 배점을 확인해 주세요.")
        if q.public_rate is not None and not 0 <= q.public_rate <= 100:
            raise HTTPException(status_code=422, detail=f"{q.no}번 정답률은 0–100 사이예요.")
    cuts = payload.grade_cuts or []
    if len(cuts) > 8:
        raise HTTPException(status_code=422, detail="등급컷은 8등급까지만 넣을 수 있어요.")
    known = [c for c in cuts if c is not None]
    if any(c < 0 for c in known):
        raise HTTPException(status_code=422, detail="등급컷 점수를 확인해 주세요.")
    if any(a <= b for a, b in zip(known, known[1:])):
        raise HTTPException(status_code=422, detail="등급컷은 1등급이 가장 높게, 차례로 낮아져야 해요. 모르는 등급은 비워 두면 돼요.")


def apply_questions(exam: MockExam, items: List[QuestionIO]) -> None:
    by_no = {q.no: q for q in exam.questions}
    keep = set()
    for item in items:
        keep.add(item.no)
        row = by_no.get(item.no)
        if row is None:
            row = MockQuestion(no=item.no)
            exam.questions.append(row)
        row.answer = (item.answer or "").strip() if item.form == "essay" else norm_answer(item.answer)
        row.form = item.form
        row.points = item.points or 0
        row.points_known = item.points is not None
        row.answer_status = item.answer_status if row.answer or item.form == "essay" else "unverified"
        row.area = (item.area or "").strip()[:30] or None
        row.unit = (item.unit or "").strip() or None
        row.qtype = (item.qtype or "").strip() or None
        row.public_rate = item.public_rate
        row.big_unit = (item.big_unit or "").strip() or None
        row.concept = (item.concept or "").strip() or None
        row.difficulty = (item.difficulty or "").strip()[:10] or None
        row.source_note = (item.source_note or "").strip() or None
    for q in list(exam.questions):
        if q.no not in keep:
            exam.questions.remove(q)


@router.post("/admin/mock-exams", response_model=ExamDetail, status_code=201)
def admin_create_exam(payload: ExamIn, db: Session = Depends(get_db)):
    exam = build_exam(payload, db)
    db.commit()
    return exam_detail(db, get_exam_or_404(db, exam.id))


def build_exam(payload: ExamIn, db: Session) -> MockExam:
    """Validate and add a 시험지 without committing, so a caller can save more in the same transaction."""
    validate_exam(payload)
    exam = MockExam(
        title=(payload.title.strip() or "제목 없는 시험지")[:120],
        held_on=payload.held_on,
        kind=payload.kind,
        subject=(payload.subject.strip() or "수학")[:30],
        elective=(payload.elective or "").strip()[:30] or None,
        grade_cuts=cuts_text(payload.grade_cuts),
        memo=(payload.memo or "").strip()[:300] or None,
        owner_student_id=payload.owner_student_id,
        source=payload.source or "manual",
    )
    if payload.owner_student_id is not None:
        get_student_or_404(db, payload.owner_student_id)
    apply_questions(exam, payload.questions)
    db.add(exam)
    db.flush()
    return exam


@router.get("/admin/mock-exams/{exam_id}", response_model=ExamDetail)
def admin_exam(exam_id: int, db: Session = Depends(get_db)):
    return exam_detail(db, get_exam_or_404(db, exam_id))


@router.put("/admin/mock-exams/{exam_id}", response_model=ExamDetail)
def admin_update_exam(exam_id: int, payload: ExamIn, db: Session = Depends(get_db)):
    """Editing the answer key re-grades every attempt that is not confirmed yet."""
    validate_exam(payload)
    exam = get_exam_or_404(db, exam_id)
    exam.title = (payload.title.strip() or exam.title or "제목 없는 시험지")[:120]
    exam.held_on = payload.held_on
    exam.kind = payload.kind
    exam.subject = (payload.subject.strip() or "수학")[:30]
    exam.elective = (payload.elective or "").strip()[:30] or None
    exam.grade_cuts = cuts_text(payload.grade_cuts)
    exam.memo = (payload.memo or "").strip()[:300] or None
    apply_questions(exam, payload.questions)
    db.commit()
    return exam_detail(db, get_exam_or_404(db, exam_id))


@router.delete("/admin/mock-exams/{exam_id}", status_code=204)
def admin_delete_exam(exam_id: int, db: Session = Depends(get_db)):
    exam = get_exam_or_404(db, exam_id)
    if db.query(MockTask).filter(MockTask.exam_id == exam_id).count():
        raise HTTPException(status_code=409, detail="이 시험지로 낸 과제가 있어서 지울 수 없어요.")
    if db.query(MockAttempt).filter(MockAttempt.exam_id == exam_id).count():
        raise HTTPException(status_code=409, detail="응시 기록이 있는 시험지는 지울 수 없어요. 기록이 필요 없는지 먼저 확인해 주세요.")
    db.query(MockFile).filter(MockFile.exam_id == exam_id).delete()
    db.delete(exam)
    db.commit()
    return Response(status_code=204)


@router.post("/admin/mock-exams/{exam_id}/files", response_model=ExamDetail)
async def admin_exam_file(
    exam_id: int,
    purpose: Literal["paper", "solution"] = Form(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    """One 시험지 and one 해설지 per exam; uploading again replaces it."""
    exam = get_exam_or_404(db, exam_id)
    ctype, data = await read_upload(file)
    db.query(MockFile).filter(MockFile.exam_id == exam_id, MockFile.purpose == purpose).delete()
    db.add(MockFile(exam_id=exam.id, purpose=purpose, file_name=file.filename or "file", content_type=ctype, size=len(data), data=data))
    db.commit()
    return exam_detail(db, get_exam_or_404(db, exam_id))


# ---------------------------------------------------------------- handing out (teacher)


class MockAssignIn(BaseModel):
    client_request_id: Optional[str] = None
    student_id: int
    exam_id: Optional[int] = None
    lesson_id: Optional[int] = None
    title: Optional[str] = None
    description: Optional[str] = None
    result_modes: List[Literal["answers", "score", "files"]] = ["answers"]
    note_mode: Literal["required", "optional", "none"] = "none"
    note_scope: Literal["wrong", "picked"] = "wrong"
    note_items: List[int] = []
    result_due_at: datetime
    note_due_at: Optional[datetime] = None


class MockConvertIn(BaseModel):
    exam_id: int
    title: str
    description: Optional[str] = None
    result_due_at: datetime
    result_modes: List[Literal["answers", "score", "files"]] = ["answers"]
    note_mode: Literal["required", "optional", "none"] = "none"
    note_scope: Literal["wrong", "picked"] = "wrong"
    note_items: List[int] = []
    note_due_at: Optional[datetime] = None
    priority: Optional[Literal["high", "normal", "low"]] = None


@router.post("/admin/assignments/{assignment_id}/convert-to-mock", response_model=AssignmentOut)
def admin_convert_assignment_to_mock(assignment_id: int, payload: MockConvertIn, db: Session = Depends(get_db)):
    """Turn an unsubmitted regular assignment into mock-exam homework."""
    assignment = get_assignment_or_404(db, assignment_id)
    if assignment.mock_task is not None:
        raise HTTPException(status_code=409, detail="이미 모의고사 과제예요.")
    if assignment.status in ("submitted", "resubmit", "done") or assignment.submitted_at is not None or assignment.submissions:
        raise HTTPException(status_code=409, detail="학생 제출 기록이 있는 과제는 종류를 바꿀 수 없어요.")
    if assignment.teacher_completed_at is not None:
        raise HTTPException(status_code=409, detail="선생님 완료 처리를 취소한 뒤 종류를 바꿔 주세요.")
    exam = get_exam_or_404(db, payload.exam_id)
    if exam.record_only:
        raise HTTPException(status_code=422, detail="성적만 기록한 시험은 과제로 낼 수 없어요.")
    if exam.owner_student_id is not None and exam.owner_student_id != assignment.student_id:
        raise HTTPException(status_code=403, detail="다른 학생의 개인 시험지예요. 공용으로 복제해서 쓰세요.")
    if not payload.result_modes:
        raise HTTPException(status_code=422, detail="응시 결과를 어떻게 낼지 하나 이상 골라 주세요.")
    exists = db.query(MockAttempt).filter(MockAttempt.exam_id == exam.id, MockAttempt.student_id == assignment.student_id).first()
    if exists is not None:
        raise HTTPException(status_code=409, detail="이 학생에게 이미 낸 시험이에요. 같은 성적 기록이 두 개 생기지 않게 막았어요.")
    picked = sorted({n for n in payload.note_items if any(q.no == n for q in exam.questions)})
    if exam is not None and payload.note_mode != "none" and payload.note_scope == "picked" and not picked:
        raise HTTPException(status_code=422, detail="오답노트를 쓸 문항 번호를 골라 주세요.")
    result_due = to_utc(payload.result_due_at)
    note_due = to_utc(payload.note_due_at) if payload.note_due_at and payload.note_mode != "none" else None
    if note_due is not None and note_due < result_due:
        raise HTTPException(status_code=422, detail="오답노트 마감은 응시 결과 마감과 같거나 뒤여야 해요.")
    assignment.title = payload.title.strip()[:150] or exam.title
    assignment.description = (payload.description or "").strip() or None
    assignment.due_at = note_due if (note_due and payload.note_mode == "required") else result_due
    assignment.priority = None if payload.priority == "normal" else payload.priority
    textbook_ref = db.query(AssignmentTextbook).filter(AssignmentTextbook.assignment_id == assignment.id).first()
    if textbook_ref is not None:
        db.delete(textbook_ref)
    db.add(MockTask(
        assignment_id=assignment.id,
        exam_id=exam.id,
        result_modes=",".join(m for m in RESULT_MODES if m in payload.result_modes),
        note_mode=payload.note_mode,
        note_scope=payload.note_scope,
        note_items=",".join(str(n) for n in picked) or None,
        result_due_at=result_due,
        note_due_at=note_due,
    ))
    db.add(MockAttempt(exam_id=exam.id, student_id=assignment.student_id, assignment_id=assignment.id))
    db.commit()
    return assignment_out(get_assignment_or_404(db, assignment.id))


@router.post("/admin/mock-assignments", response_model=AssignmentOut, status_code=201)
def admin_assign_mock(payload: MockAssignIn, db: Session = Depends(get_db)):
    if payload.client_request_id:
        existing = db.query(Assignment).filter(Assignment.client_request_id == payload.client_request_id).first()
        if existing is not None:
            if existing.student_id != payload.student_id:
                raise HTTPException(status_code=409, detail="요청 식별자가 다른 학생 과제에 사용됐어요.")
            return assignment_out(existing)
    get_student_or_404(db, payload.student_id)
    exam = get_exam_or_404(db, payload.exam_id) if payload.exam_id is not None else None
    if exam is not None and exam.record_only:
        raise HTTPException(status_code=422, detail="성적만 기록한 시험은 과제로 낼 수 없어요.")
    if exam is not None and exam.owner_student_id is not None and exam.owner_student_id != payload.student_id:
        raise HTTPException(status_code=403, detail="다른 학생의 개인 시험지예요. 공용으로 복제해서 쓰세요.")
    if not payload.result_modes:
        raise HTTPException(status_code=422, detail="응시 결과를 어떻게 낼지 하나 이상 골라 주세요.")
    if exam is not None and db.query(MockAttempt).filter(MockAttempt.exam_id == exam.id, MockAttempt.student_id == payload.student_id).first() is not None:
        raise HTTPException(status_code=409, detail="이 학생에게 이미 낸 시험이에요. 같은 성적 기록이 두 개 생기지 않게 막았어요.")
    picked = sorted({n for n in payload.note_items if n > 0 and (exam is None or any(q.no == n for q in exam.questions))})
    if exam is not None and payload.note_mode != "none" and payload.note_scope == "picked" and not picked:
        raise HTTPException(status_code=422, detail="오답노트를 쓸 문항 번호를 골라 주세요.")

    result_due = to_utc(payload.result_due_at)
    note_due = to_utc(payload.note_due_at) if payload.note_due_at and payload.note_mode != "none" else None
    if note_due is not None and note_due < result_due:
        raise HTTPException(status_code=422, detail="오답노트 마감은 응시 결과 마감과 같거나 뒤여야 해요.")

    assignment = Assignment(
        student_id=payload.student_id,
        client_request_id=payload.client_request_id,
        lesson_id=payload.lesson_id,
        title=(payload.title or "").strip() or (exam.title if exam is not None else "모의고사 과제"),
        description=(payload.description or "").strip() or None,
        # The assignment as a whole is due when the last required piece is due.
        due_at=note_due if (note_due and payload.note_mode == "required") else result_due,
    )
    db.add(assignment)
    db.flush()
    db.add(
        MockTask(
            assignment_id=assignment.id,
            exam_id=exam.id if exam is not None else None,
            result_modes=",".join(m for m in RESULT_MODES if m in payload.result_modes),
            note_mode=payload.note_mode,
            note_scope=payload.note_scope,
            note_items=",".join(str(n) for n in picked) or None,
            result_due_at=result_due,
            note_due_at=note_due,
        )
    )
    if exam is not None:
        db.add(MockAttempt(exam_id=exam.id, student_id=payload.student_id, assignment_id=assignment.id))
    db.commit()
    return assignment_out(get_assignment_or_404(db, assignment.id))


class LinkExamIn(BaseModel):
    exam_id: int


@router.post("/admin/assignments/{assignment_id}/link-mock-exam", response_model=AssignmentOut)
def admin_link_mock_exam(assignment_id: int, payload: LinkExamIn, db: Session = Depends(get_db)):
    assignment = get_assignment_or_404(db, assignment_id)
    task = db.query(MockTask).filter(MockTask.assignment_id == assignment.id).first()
    if task is None:
        raise HTTPException(status_code=409, detail="모의고사 과제가 아니에요.")
    if task.exam_id is not None:
        raise HTTPException(status_code=409, detail="이미 시험지가 연결된 과제예요.")
    if assignment.teacher_completed_at is not None or assignment.status in ("submitted", "resubmit", "done") or assignment.submissions:
        raise HTTPException(status_code=409, detail="제출·완료된 과제는 시험지를 연결할 수 없어요.")
    exam = get_exam_or_404(db, payload.exam_id)
    if exam.record_only:
        raise HTTPException(status_code=422, detail="성적만 기록한 시험은 과제로 낼 수 없어요.")
    if exam.owner_student_id is not None and exam.owner_student_id != assignment.student_id:
        raise HTTPException(status_code=403, detail="다른 학생의 개인 시험지예요. 공용으로 복제해서 쓰세요.")
    if db.query(MockAttempt).filter(MockAttempt.exam_id == exam.id, MockAttempt.student_id == assignment.student_id).first() is not None:
        raise HTTPException(status_code=409, detail="이 학생에게 이미 낸 시험이에요. 같은 성적 기록이 두 개 생기지 않게 막았어요.")
    if task.note_mode != "none" and task.note_scope == "picked" and not any(q.no in parse_items(task.note_items) for q in exam.questions):
        raise HTTPException(status_code=422, detail="오답노트 문항 번호가 이 시험지에 없어요. 과제 설정을 확인해 주세요.")
    task.exam_id = exam.id
    db.add(MockAttempt(exam_id=exam.id, student_id=assignment.student_id, assignment_id=assignment.id))
    db.commit()
    return assignment_out(get_assignment_or_404(db, assignment.id))


# ---------------------------------------------------------------- attempt plumbing


def load_attempt(db: Session, attempt_id: int) -> MockAttempt:
    a = (
        db.query(MockAttempt)
        .options(
            selectinload(MockAttempt.exam).selectinload(MockExam.questions),
            selectinload(MockAttempt.notes),
            selectinload(MockAttempt.files),
        )
        .filter(MockAttempt.id == attempt_id)
        .first()
    )
    if a is None:
        raise HTTPException(status_code=404, detail="성적 기록을 찾을 수 없어요.")
    return a


def attempt_for_assignment(db: Session, student_id: int, assignment_id: int) -> Tuple[MockAttempt, MockTask, Assignment]:
    assignment = get_assignment_or_404(db, assignment_id)
    if assignment.student_id != student_id:
        raise HTTPException(status_code=403, detail="내 과제만 볼 수 있어요.")
    task = db.query(MockTask).filter(MockTask.assignment_id == assignment_id).first()
    a = db.query(MockAttempt).filter(MockAttempt.assignment_id == assignment_id).first()
    if task is None:
        raise HTTPException(status_code=404, detail="모의고사 과제가 아니에요.")
    if task.exam_id is None:
        raise HTTPException(status_code=409, detail="선생님이 아직 시험지를 연결하지 않았어요.")
    if a is None:
        raise HTTPException(status_code=404, detail="응시 기록을 찾을 수 없어요.")
    return load_attempt(db, a.id), task, assignment


def ensure_assignment_open(assignment: Assignment) -> None:
    if assignment.teacher_completed_at is not None:
        raise HTTPException(status_code=409, detail="선생님이 과제를 완료 처리해서 더 수정할 수 없어요. 다시 열어 달라고 말씀해 주세요.")


def note_targets(task: Optional[MockTask], g: Graded) -> List[int]:
    if task is None or task.note_mode == "none":
        return g.wrong
    if task.note_scope == "picked":
        return parse_items(task.note_items)
    return g.wrong


def result_done(a: MockAttempt, task: MockTask) -> bool:
    return a.result_submitted_at is not None


def note_done(a: MockAttempt, task: MockTask) -> bool:
    return task.note_mode != "required" or a.note_submitted_at is not None


def sync_assignment(db: Session, a: MockAttempt, task: MockTask) -> None:
    """Keep the regular assignment row in step so lists, calendars and reports just work."""
    assignment = db.query(Assignment).filter(Assignment.id == task.assignment_id).first()
    if assignment is None:
        return
    if assignment.teacher_completed_at is not None:
        return
    if a.status == "confirmed":
        assignment.status = "done"
        assignment.reviewed_at = aware(a.confirmed_at) or now_utc()
        return
    if a.status == "resubmit":
        assignment.status = "resubmit"
        return
    if result_done(a, task) and note_done(a, task):
        if assignment.status != "submitted":
            assignment.status = "submitted"
            stamps = [t for t in (aware(a.result_submitted_at), aware(a.note_submitted_at)) if t]
            assignment.submitted_at = max(stamps) if stamps else now_utc()
        a.status = "submitted"
    else:
        assignment.status = "assigned"
        assignment.submitted_at = None
        a.status = "draft"


def bump(a: MockAttempt) -> None:
    a.version = (a.version or 0) + 1


def check_version(a: MockAttempt, version: Optional[int]) -> None:
    if version is not None and version != a.version:
        raise HTTPException(
            status_code=409,
            detail="그 사이에 학생이나 다른 화면에서 내용이 바뀌었어요. 새로 불러온 뒤 다시 해 주세요.",
        )


def files_summary(a: MockAttempt, g: Graded) -> str:
    parts = []
    answered = len(parse_answers(a.answers))
    if answered:
        parts.append(f"답안 {answered}문항")
    elif a.reported_score is not None:
        parts.append(f"점수 {a.reported_score}점")
    res = sum(1 for f in a.files if f.purpose == "result")
    note_files = sum(1 for f in a.files if f.purpose == "note")
    typed = sum(1 for n in a.notes if (n.first_try or n.error_point or n.right_way or n.cause))
    if res:
        parts.append(f"시험지 {res}개")
    extra_files = sum(1 for f in a.files if f.purpose == "assignment")
    if extra_files:
        parts.append(f"과제 첨부 {extra_files}개")
    if typed or note_files:
        parts.append(f"오답노트 {typed + note_files}개")
    return ", ".join(parts)


# ---------------------------------------------------------------- student


class AttemptOut(BaseModel):
    id: int
    status: str
    answers: Dict[int, str]
    reported_score: Optional[int]
    reported_grade: Optional[int]
    std_score: Optional[int]
    percentile: Optional[int]
    minutes: Optional[int]
    result_submitted_at: Optional[datetime]
    note_submitted_at: Optional[datetime]
    is_shared: bool
    version: int


def attempt_out(a: MockAttempt) -> AttemptOut:
    return AttemptOut(
        id=a.id,
        status=a.status,
        answers=parse_answers(a.answers),
        reported_score=a.reported_score,
        reported_grade=a.reported_grade,
        std_score=a.std_score,
        percentile=a.percentile,
        minutes=a.minutes,
        result_submitted_at=aware(a.result_submitted_at),
        note_submitted_at=aware(a.note_submitted_at),
        is_shared=a.is_shared,
        version=a.version,
    )


class ExamBrief(BaseModel):
    id: int
    title: str
    held_on: Optional[date]
    kind_label: str
    elective: Optional[str]
    question_count: int
    total_points: int
    paper_file_id: Optional[int]
    solution_file_id: Optional[int]  # only once the result is handed in


class StudentMockOut(BaseModel):
    assignment: AssignmentOut
    exam: ExamBrief
    task: TaskOut
    attempt: AttemptOut
    questions: List[Mark]  # answers and O/X once the result is handed in; otherwise no/points/form only
    provisional_score: Optional[int]  # 가채점, before the teacher confirms
    note_targets: List[int]
    notes: List[NoteOut]
    files: List[FileOut]
    similar: Dict[int, List[Similar]]
    result: Optional[ResultOut]  # official result, only after the teacher shares it


def student_mock_view(db: Session, a: MockAttempt, task: MockTask, assignment: Assignment) -> StudentMockOut:
    exam = a.exam
    g = grade_attempt(exam, a)
    handed = a.result_submitted_at is not None or a.status == "confirmed"
    files = db.query(MockFile).filter(MockFile.exam_id == exam.id).all()
    paper = next((f.id for f in files if f.purpose == "paper"), None)
    solution = next((f.id for f in files if f.purpose == "solution"), None)
    targets = note_targets(task, g) if handed or task.note_scope == "picked" else []
    if handed:
        questions = g.marks
    else:
        questions = [
            Mark(no=m.no, form=m.form, points=m.points, area=m.area, unit=None, mine=m.mine, correct=None) for m in g.marks
        ]
    shared = a.status == "confirmed" and a.is_shared
    return StudentMockOut(
        assignment=assignment_out(get_assignment_or_404(db, assignment.id)),
        exam=ExamBrief(
            id=exam.id,
            title=exam.title,
            held_on=exam.held_on,
            kind_label=KINDS.get(exam.kind, exam.kind),
            elective=exam.elective,
            question_count=len(exam.questions),
            total_points=g.total,
            paper_file_id=paper,
            solution_file_id=solution if handed else None,
        ),
        task=task_out(task),
        attempt=attempt_out(a),
        questions=questions,
        provisional_score=g.auto_score if handed and g.detailed and a.status != "confirmed" else None,
        note_targets=targets,
        notes=[note_out(n) for n in a.notes],
        files=[file_out(f) for f in a.files],
        similar=similar_for(db, a, targets) if handed else {},
        result=result_view(db, a, shared_only=True) if shared else None,
    )


@router.get("/students/{student_id}/mock/{assignment_id}", response_model=StudentMockOut)
def student_mock(student_id: int, assignment_id: int, db: Session = Depends(get_db)):
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    return student_mock_view(db, a, task, assignment)


class ResultIn(BaseModel):
    answers: Dict[int, str] = {}
    reported_score: Optional[int] = None
    reported_grade: Optional[int] = None
    std_score: Optional[int] = None
    percentile: Optional[int] = None
    minutes: Optional[int] = None
    submit: bool = False  # false = 임시저장


def validate_numbers(payload: ResultIn, total: int) -> None:
    if payload.reported_score is not None and not 0 <= payload.reported_score <= total:
        raise HTTPException(status_code=422, detail=f"점수는 0점부터 {total}점 사이예요.")
    if payload.reported_grade is not None and not 1 <= payload.reported_grade <= 9:
        raise HTTPException(status_code=422, detail="등급은 1부터 9까지예요.")
    if payload.percentile is not None and not 0 <= payload.percentile <= 100:
        raise HTTPException(status_code=422, detail="백분위는 0부터 100까지예요.")
    if payload.std_score is not None and not 0 <= payload.std_score <= 200:
        raise HTTPException(status_code=422, detail="표준점수를 확인해 주세요.")
    if payload.minutes is not None and not 0 < payload.minutes <= 300:
        raise HTTPException(status_code=422, detail="풀이 시간은 분 단위로 300분까지 적을 수 있어요.")


@router.put("/students/{student_id}/mock/{assignment_id}/result", response_model=StudentMockOut)
def student_save_result(student_id: int, assignment_id: int, payload: ResultIn, db: Session = Depends(get_db)):
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    ensure_assignment_open(assignment)
    if a.status == "confirmed":
        raise HTTPException(status_code=409, detail="림쌤이 성적을 확정해서 더 바꿀 수 없어요. 고칠 게 있으면 림쌤께 말해 주세요.")
    exam = a.exam
    total = sum(q.points or 0 for q in exam.questions if points_known(q)) or 100
    validate_numbers(payload, total)
    modes = task.result_modes.split(",")
    valid_nos = {q.no for q in exam.questions}
    answers = {}
    for k, v in payload.answers.items():
        if k not in valid_nos:
            continue
        nv = norm_answer(v)
        if nv:
            answers[str(k)] = nv
    if "answers" in modes:
        a.answers = json.dumps(answers, ensure_ascii=False) if answers else None
    for field in ("reported_score", "reported_grade", "std_score", "percentile", "minutes"):
        setattr(a, field, getattr(payload, field))

    if payload.submit:
        has_answers = "answers" in modes and bool(answers)
        has_score = "score" in modes and payload.reported_score is not None
        has_files = "files" in modes and any(f.purpose == "result" for f in a.files)
        if not (has_answers or has_score or has_files):
            need = []
            if "answers" in modes:
                need.append("답안")
            if "score" in modes:
                need.append("점수")
            if "files" in modes:
                need.append("시험지 사진이나 PDF")
            raise HTTPException(status_code=422, detail=f"{' 또는 '.join(need)}를 넣어야 낼 수 있어요.")
        a.result_submitted_at = now_utc()
        if a.status == "resubmit":
            a.status = "draft"
    bump(a)
    sync_assignment(db, a, task)
    db.commit()
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    return student_mock_view(db, a, task, assignment)


class NoteIn(BaseModel):
    cause: Optional[Literal["concept", "calc", "reading", "time", "etc"]] = None
    first_try: Optional[str] = None
    error_point: Optional[str] = None
    right_way: Optional[str] = None
    retry: Optional[Literal["ok", "help"]] = None


@router.put("/students/{student_id}/mock/{assignment_id}/notes/{no}", response_model=StudentMockOut)
def student_save_note(student_id: int, assignment_id: int, no: int, payload: NoteIn, db: Session = Depends(get_db)):
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    ensure_assignment_open(assignment)
    if a.status == "confirmed":
        raise HTTPException(status_code=409, detail="림쌤이 확정해서 더 바꿀 수 없어요.")
    if not any(q.no == no for q in a.exam.questions):
        raise HTTPException(status_code=404, detail="없는 문항 번호예요.")
    note = next((n for n in a.notes if n.no == no), None)
    if note is None:
        note = MockNote(attempt_id=a.id, no=no)
        db.add(note)
    for field in ("cause", "first_try", "error_point", "right_way", "retry"):
        v = getattr(payload, field)
        if isinstance(v, str):
            v = v.strip() or None
        setattr(note, field, v)
    bump(a)
    db.commit()
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    return student_mock_view(db, a, task, assignment)


@router.post("/students/{student_id}/mock/{assignment_id}/notes/submit", response_model=StudentMockOut)
def student_submit_notes(student_id: int, assignment_id: int, db: Session = Depends(get_db)):
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    ensure_assignment_open(assignment)
    if a.status == "confirmed":
        raise HTTPException(status_code=409, detail="림쌤이 확정해서 더 바꿀 수 없어요.")
    if task.note_mode == "none":
        raise HTTPException(status_code=409, detail="이 시험은 오답노트를 내지 않아도 돼요.")
    if task.note_scope == "wrong" and a.result_submitted_at is None:
        raise HTTPException(status_code=409, detail="응시 결과를 먼저 내 주세요. 틀린 문항이 정해져야 오답노트를 쓸 수 있어요.")
    g = grade_attempt(a.exam, a)
    targets = note_targets(task, g)
    has_files = any(f.purpose == "note" for f in a.files)
    written = {n.no for n in a.notes if (n.first_try or n.error_point or n.right_way or n.cause)}
    if not has_files:
        missing = [n for n in targets if n not in written] if targets else []
        if targets and missing:
            raise HTTPException(
                status_code=422,
                detail=f"{', '.join(str(n) for n in missing)}번 오답노트가 비어 있어요. 손글씨 사진을 올려도 돼요.",
            )
        if not targets and not written:
            raise HTTPException(status_code=422, detail="오답노트를 쓰거나 손글씨 사진을 올려 주세요.")
    a.note_submitted_at = now_utc()
    if a.status == "resubmit":
        a.status = "draft"
    bump(a)
    sync_assignment(db, a, task)
    db.commit()
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    return student_mock_view(db, a, task, assignment)


@router.post("/students/{student_id}/mock/{assignment_id}/files", response_model=StudentMockOut)
async def student_mock_files(
    student_id: int,
    assignment_id: int,
    purpose: Literal["result", "note", "assignment"] = Form(...),
    files: List[UploadFile] = File(...),
    db: Session = Depends(get_db),
):
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    ensure_assignment_open(assignment)
    if a.status == "confirmed":
        raise HTTPException(status_code=409, detail="림쌤이 확정해서 더 올릴 수 없어요.")
    if purpose == "result" and "files" not in task.result_modes.split(","):
        raise HTTPException(status_code=409, detail="이 시험은 시험지 사진 없이 답안이나 점수로 내요.")
    if purpose == "assignment" and a.result_submitted_at is None:
        raise HTTPException(status_code=409, detail="응시 결과를 먼저 제출한 뒤 과제 파일을 올려 주세요.")
    if not files:
        raise HTTPException(status_code=422, detail="파일을 하나 이상 골라 주세요.")
    if len(files) + len(a.files) > MAX_FILES * 2:
        raise HTTPException(status_code=422, detail="파일이 너무 많아요. 필요 없는 파일을 지운 뒤 올려 주세요.")
    for f in files:
        ctype, data = await read_upload(f)
        db.add(MockFile(attempt_id=a.id, purpose=purpose, file_name=f.filename or "file", content_type=ctype, size=len(data), data=data))
    bump(a)
    db.commit()
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    return student_mock_view(db, a, task, assignment)


@router.delete("/students/{student_id}/mock/{assignment_id}/files/{file_id}", response_model=StudentMockOut)
def student_delete_mock_file(student_id: int, assignment_id: int, file_id: int, db: Session = Depends(get_db)):
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    ensure_assignment_open(assignment)
    if a.status == "confirmed":
        raise HTTPException(status_code=409, detail="림쌤이 확정해서 지울 수 없어요.")
    f = next((x for x in a.files if x.id == file_id), None)
    if f is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    db.delete(f)
    bump(a)
    db.commit()
    a, task, assignment = attempt_for_assignment(db, student_id, assignment_id)
    return student_mock_view(db, a, task, assignment)


# ---------------------------------------------------------------- teacher review


class AdminAttemptRow(BaseModel):
    id: int
    assignment_id: Optional[int]
    student_id: int
    student_name: str
    exam_id: int
    exam_title: str
    status: str
    is_shared: bool
    score: Optional[int]
    total: int
    grade: Optional[int]
    detailed: bool
    wrong_count: Optional[int]
    taken_at: Optional[datetime]
    note_state: str  # none | waiting | in
    summary: str
    scored: bool = True
    correct_count: Optional[int] = None
    graded_count: Optional[int] = None
    record_only: bool = False
    private_exam: bool = False


def admin_row(a: MockAttempt, task: Optional[MockTask], names: Dict[int, str]) -> AdminAttemptRow:
    g = grade_attempt(a.exam, a)
    score = current_score(a, g)
    if task is None or task.note_mode == "none":
        note_state = "none"
    else:
        note_state = "in" if a.note_submitted_at else "waiting"
    return AdminAttemptRow(
        id=a.id,
        assignment_id=a.assignment_id,
        student_id=a.student_id,
        student_name=names.get(a.student_id, "알 수 없음"),
        exam_id=a.exam_id,
        exam_title=a.exam.title,
        status=a.status,
        is_shared=a.is_shared,
        score=score,
        total=g.total,
        grade=current_grade(a, a.exam, score),
        detailed=g.detailed,
        wrong_count=len(g.wrong) if g.detailed else None,
        taken_at=taken_at(a),
        note_state=note_state,
        summary=files_summary(a, g),
        scored=g.scored,
        correct_count=g.correct_count if g.detailed else None,
        graded_count=g.graded_count if g.detailed else None,
        record_only=bool(getattr(a.exam, "record_only", False)),
        private_exam=getattr(a.exam, "owner_student_id", None) is not None,
    )


@router.get("/admin/mock-attempts", response_model=List[AdminAttemptRow])
def admin_attempts(student_id: Optional[int] = None, exam_id: Optional[int] = None, db: Session = Depends(get_db)):
    q = db.query(MockAttempt).options(
        selectinload(MockAttempt.exam).selectinload(MockExam.questions),
        selectinload(MockAttempt.notes),
        selectinload(MockAttempt.files),
    )
    if student_id is not None:
        q = q.filter(MockAttempt.student_id == student_id)
    if exam_id is not None:
        q = q.filter(MockAttempt.exam_id == exam_id)
    rows = q.order_by(MockAttempt.id.desc()).all()
    tasks = {t.assignment_id: t for t in db.query(MockTask).filter(MockTask.assignment_id.in_([r.assignment_id for r in rows if r.assignment_id])).all()}
    names = {s.id: s.name for s in db.query(Student).all()}
    return [admin_row(a, tasks.get(a.assignment_id), names) for a in rows]


class HistoryOut(BaseModel):
    actor: str
    what: str
    created_at: datetime


class AdminAttemptDetail(AdminAttemptRow):
    exam: ExamBrief
    task: Optional[TaskOut]
    attempt: AttemptOut
    marks: List[Mark]
    answer_key: Dict[int, str]  # teacher only
    stats: ExamStats
    auto_score: Optional[int]
    computed_grade: Optional[int]  # what the 등급컷 says for the current score
    key_changed: bool  # confirmed score no longer matches the (edited) answer key
    note_targets: List[int]
    notes: List[NoteOut]
    files: List[FileOut]
    similar: Dict[int, List[Similar]]
    result: ResultOut
    teacher_note: Optional[str]
    private_memo: Optional[str]
    assignment_memo: Optional[str]
    confirmed_at: Optional[datetime]
    confirmed_by: Optional[str]
    shared_at: Optional[datetime]
    history: List[HistoryOut]


def admin_detail(db: Session, attempt_id: int) -> AdminAttemptDetail:
    a = load_attempt(db, attempt_id)
    task = db.query(MockTask).filter(MockTask.assignment_id == a.assignment_id).first() if a.assignment_id else None
    student = get_student_or_404(db, a.student_id)
    exam = a.exam
    g = grade_attempt(exam, a)
    stats = exam_stats(db, exam)
    files = db.query(MockFile).filter(MockFile.exam_id == exam.id).all()
    assignment = db.query(Assignment).filter(Assignment.id == a.assignment_id).first() if a.assignment_id else None
    targets = note_targets(task, g) if g.detailed or (task and task.note_scope == "picked") else []
    history = db.query(MockHistory).filter(MockHistory.attempt_id == a.id).order_by(MockHistory.id.desc()).all()
    score = current_score(a, g)
    return AdminAttemptDetail(
        **admin_row(a, task, {student.id: student.name}).model_dump(),
        exam=ExamBrief(
            id=exam.id,
            title=exam.title,
            held_on=exam.held_on,
            kind_label=KINDS.get(exam.kind, exam.kind),
            elective=exam.elective,
            question_count=len(exam.questions),
            total_points=g.total,
            paper_file_id=next((f.id for f in files if f.purpose == "paper"), None),
            solution_file_id=next((f.id for f in files if f.purpose == "solution"), None),
        ),
        task=task_out(task) if task else None,
        attempt=attempt_out(a),
        marks=g.marks,
        answer_key={q.no: q.answer for q in exam.questions},
        stats=stats,
        auto_score=g.auto_score,
        computed_grade=grade_for(score, parse_cuts(exam.grade_cuts)),
        key_changed=bool(a.status == "confirmed" and g.detailed and a.final_score is not None and a.final_score != g.auto_score),
        note_targets=targets,
        notes=[note_out(n) for n in a.notes],
        files=[file_out(f) for f in a.files],
        similar=similar_for(db, a, sorted(set(targets) | set(g.wrong))) if g.detailed or targets else {},
        result=result_view(db, a, stats),
        teacher_note=a.teacher_note,
        private_memo=a.private_memo,
        assignment_memo=assignment.teacher_memo if assignment else None,
        confirmed_at=aware(a.confirmed_at),
        confirmed_by=a.confirmed_by,
        shared_at=aware(a.shared_at),
        history=[HistoryOut(actor=h.actor, what=h.what, created_at=aware(h.created_at)) for h in history],
    )


@router.get("/admin/mock-attempts/{attempt_id}", response_model=AdminAttemptDetail)
def admin_attempt(attempt_id: int, db: Session = Depends(get_db)):
    return admin_detail(db, attempt_id)


class AttemptPatch(BaseModel):
    version: int
    actor: str = "림쌤"
    final_score: Optional[int] = None
    final_grade: Optional[int] = None
    percentile: Optional[int] = None
    std_score: Optional[int] = None
    teacher_note: Optional[str] = None
    private_memo: Optional[str] = None
    note_checks: Dict[int, str] = {}  # 문항 번호 -> 한 줄 첨삭


def task_of(db: Session, a: MockAttempt) -> Optional[MockTask]:
    return db.query(MockTask).filter(MockTask.assignment_id == a.assignment_id).first() if a.assignment_id else None


@router.patch("/admin/mock-attempts/{attempt_id}", response_model=AdminAttemptDetail)
def admin_update_attempt(attempt_id: int, payload: AttemptPatch, db: Session = Depends(get_db)):
    a = load_attempt(db, attempt_id)
    check_version(a, payload.version)
    total = sum(q.points for q in a.exam.questions)
    data = payload.model_dump(exclude_unset=True)
    changes = []
    if "final_score" in data:
        if data["final_score"] is not None and not 0 <= data["final_score"] <= total:
            raise HTTPException(status_code=422, detail=f"점수는 0점부터 {total}점 사이예요.")
        if a.status == "confirmed" and data["final_score"] != a.final_score:
            changes.append(f"확정 점수 {a.final_score} → {data['final_score']}")
        a.final_score = data["final_score"]
    if "final_grade" in data:
        if data["final_grade"] is not None and not 1 <= data["final_grade"] <= 9:
            raise HTTPException(status_code=422, detail="등급은 1부터 9까지예요.")
        if a.status == "confirmed" and data["final_grade"] != a.final_grade:
            changes.append(f"확정 등급 {a.final_grade} → {data['final_grade']}")
        a.final_grade = data["final_grade"]
    for field in ("percentile", "std_score"):
        if field in data:
            if a.status == "confirmed" and data[field] != getattr(a, field):
                changes.append(f"{'백분위' if field == 'percentile' else '표준점수'} {getattr(a, field)} → {data[field]}")
            setattr(a, field, data[field])
    for field in ("teacher_note", "private_memo"):
        if field in data:
            setattr(a, field, (data[field] or "").strip() or None)
    for no, text in payload.note_checks.items():
        note = next((n for n in a.notes if n.no == int(no)), None)
        if note is None:
            note = MockNote(attempt_id=a.id, no=int(no))
            db.add(note)
        note.teacher_check = (text or "").strip() or None
    if changes:
        db.add(MockHistory(attempt_id=a.id, actor=payload.actor, what=", ".join(changes)))
    bump(a)
    db.commit()
    return admin_detail(db, attempt_id)


class ConfirmIn(BaseModel):
    version: int
    actor: str = "림쌤"
    final_score: Optional[int] = None  # empty = use the auto score (or the student's quick score)
    final_grade: Optional[int] = None
    teacher_note: Optional[str] = None


@router.post("/admin/mock-attempts/{attempt_id}/confirm", response_model=AdminAttemptDetail)
def admin_confirm(attempt_id: int, payload: ConfirmIn, db: Session = Depends(get_db)):
    a = load_attempt(db, attempt_id)
    check_version(a, payload.version)
    g = grade_attempt(a.exam, a)
    score = payload.final_score if payload.final_score is not None else (g.auto_score if g.detailed else a.reported_score)
    if score is None:
        raise HTTPException(status_code=422, detail="확정할 점수가 없어요. 점수를 적거나 학생 답안을 받은 뒤 확정해 주세요.")
    if not 0 <= score <= g.total:
        raise HTTPException(status_code=422, detail=f"점수는 0점부터 {g.total}점 사이예요.")
    grade = payload.final_grade or grade_for(score, parse_cuts(a.exam.grade_cuts)) or a.reported_grade
    if a.status == "confirmed":
        raise HTTPException(status_code=409, detail="이미 확정한 성적이에요. 점수를 고치려면 저장으로 바꿔 주세요.")
    a.final_score = score
    a.final_grade = grade
    a.status = "confirmed"
    a.confirmed_at = now_utc()
    a.confirmed_by = payload.actor
    if payload.teacher_note is not None:
        a.teacher_note = payload.teacher_note.strip() or None
    db.add(MockHistory(attempt_id=a.id, actor=payload.actor, what=f"성적 확정 {score}점" + (f", {grade}등급" if grade else "")))
    bump(a)
    task = task_of(db, a)
    if task is not None:
        sync_assignment(db, a, task)
    db.commit()
    return admin_detail(db, attempt_id)


class ReopenIn(BaseModel):
    version: int
    actor: str = "림쌤"
    memo: str


@router.post("/admin/mock-attempts/{attempt_id}/resubmit", response_model=AdminAttemptDetail)
def admin_resubmit(attempt_id: int, payload: ReopenIn, db: Session = Depends(get_db)):
    """수정 요청: back to the student with a reason. Undoes confirm and sharing."""
    a = load_attempt(db, attempt_id)
    check_version(a, payload.version)
    if not payload.memo.strip():
        raise HTTPException(status_code=422, detail="다시 내 달라고 할 때는 이유를 한 줄 남겨 주세요.")
    if a.status == "confirmed":
        db.add(MockHistory(attempt_id=a.id, actor=payload.actor, what=f"확정 취소 후 수정 요청 (확정 점수 {a.final_score})"))
    a.status = "resubmit"
    a.is_shared = False
    a.confirmed_at = None
    bump(a)
    task = task_of(db, a)
    if task is not None:
        assignment = db.query(Assignment).filter(Assignment.id == task.assignment_id).first()
        if assignment is not None:
            assignment.teacher_memo = payload.memo.strip()
            assignment.reviewed_at = now_utc()
        sync_assignment(db, a, task)
    db.commit()
    return admin_detail(db, attempt_id)


class ShareIn(BaseModel):
    version: int
    shared: bool


@router.post("/admin/mock-attempts/{attempt_id}/share", response_model=AdminAttemptDetail)
def admin_share(attempt_id: int, payload: ShareIn, db: Session = Depends(get_db)):
    a = load_attempt(db, attempt_id)
    check_version(a, payload.version)
    if payload.shared and a.status != "confirmed":
        raise HTTPException(status_code=409, detail="성적을 확정한 뒤에 공개할 수 있어요.")
    if payload.shared and not a.is_shared:
        a.shared_at = now_utc()
    a.is_shared = payload.shared
    bump(a)
    db.commit()
    return admin_detail(db, attempt_id)


class FollowupIn(BaseModel):
    question_ids: List[int]
    due_at: datetime
    title: Optional[str] = None
    series: Optional[Literal["FIX", "PATCH"]] = "FIX"  # None = plain homework


@router.post("/admin/mock-attempts/{attempt_id}/followup", response_model=AssignmentOut, status_code=201)
def admin_followup(attempt_id: int, payload: FollowupIn, db: Session = Depends(get_db)):
    """Turn picked similar questions into a regular homework with its source written in."""
    a = load_attempt(db, attempt_id)
    if not payload.question_ids:
        raise HTTPException(status_code=422, detail="풀게 할 문항을 하나 이상 골라 주세요.")
    qs = (
        db.query(MockQuestion)
        .options(selectinload(MockQuestion.exam))
        .filter(MockQuestion.id.in_(payload.question_ids))
        .all()
    )
    if len(qs) != len(set(payload.question_ids)):
        raise HTTPException(status_code=404, detail="없는 문항이 섞여 있어요.")
    g = grade_attempt(a.exam, a)
    units = {unit_key(q.unit) for q in qs}
    origin = [m.no for m in g.marks if m.correct is False and unit_key(m.unit) in units]
    lines = ", ".join(f"{q.exam.title} {q.no}번" for q in sorted(qs, key=lambda q: (q.exam.title, q.no)))
    source = f"출처: {a.exam.title} {', '.join(str(n) for n in origin)}번" if origin else f"출처: {a.exam.title}"
    description = f"{source}. 풀 문항: {lines}"
    if len(description) > 300:
        description = description[:297] + "..."
    title = (payload.title or "").strip() or f"{a.exam.title} 오답 연계 {len(qs)}문항"
    lesson_id = None
    if a.assignment_id:
        parent = db.query(Assignment).filter(Assignment.id == a.assignment_id).first()
        lesson_id = parent.lesson_id if parent else None
    if payload.series:
        from .v2_fixpatch import create_fixpatch  # local import: v2_fixpatch imports v2

        name = (payload.title or "").strip() or f"{a.exam.title} 오답 연계"
        new = create_fixpatch(
            db,
            student_id=a.student_id,
            series=payload.series,
            name=name,
            due_at=payload.due_at,
            description=f"풀 문항: {lines}",
            lesson_id=lesson_id,
            sources=[{"kind": "mock", "attempt_id": a.id, "exam_title": a.exam.title, "nos": origin}],
        )
    else:
        new = Assignment(
            student_id=a.student_id,
            lesson_id=lesson_id,
            title=title[:150],
            description=description,
            due_at=to_utc(payload.due_at),
        )
        db.add(new)
    db.commit()
    return assignment_out(get_assignment_or_404(db, new.id))


# ---------------------------------------------------------------- trend (보완 3)


class TrendPoint(BaseModel):
    attempt_id: int
    exam_title: str
    kind: str
    taken_on: Optional[date]
    score: Optional[int]
    total: int
    grade: Optional[int]
    percentile: Optional[int]
    detailed: bool
    wrong_count: Optional[int]
    areas: List[AreaRow]


class WeakUnit(BaseModel):
    unit: str
    exams: int
    items: List[str]  # "6월 평가원 21번"


class CauseCount(BaseModel):
    cause: str
    label: str
    count: int


class TrendOut(BaseModel):
    points: List[TrendPoint]
    by_points: List[PointsRow]
    weak_units: List[WeakUnit]
    causes: List[CauseCount]


def build_trend(db: Session, student_id: int, shared_only: bool, until: Optional[datetime] = None) -> TrendOut:
    q = (
        db.query(MockAttempt)
        .options(selectinload(MockAttempt.exam).selectinload(MockExam.questions), selectinload(MockAttempt.notes))
        .filter(MockAttempt.student_id == student_id, MockAttempt.status == "confirmed")
    )
    if shared_only:
        q = q.filter(MockAttempt.is_shared.is_(True))
    attempts = [a for a in q.all() if until is None or (taken_at(a) and taken_at(a) < until)]
    attempts.sort(key=lambda a: taken_at(a) or now_utc())

    points = []
    pts: Dict[int, List[int]] = {}
    unit_hits: Dict[str, Dict[str, object]] = {}
    causes: Dict[str, int] = defaultdict(int)
    for a in attempts:
        g = grade_attempt(a.exam, a)
        score = current_score(a, g)
        areas: Dict[str, List[int]] = {}
        for m in g.marks if g.detailed else []:
            if m.correct is None:
                continue
            key = m.area or "기타"
            areas.setdefault(key, [0, 0, 0, 0])
            areas[key][1] += m.points
            areas[key][3] += 1
            if m.points:
                pts.setdefault(m.points, [0, 0])
                pts[m.points][1] += 1
            if m.correct:
                areas[key][0] += m.points
                areas[key][2] += 1
                if m.points:
                    pts[m.points][0] += 1
            elif m.unit:
                k = unit_key(m.unit)
                entry = unit_hits.setdefault(k, {"unit": m.unit, "exams": set(), "items": []})
                entry["exams"].add(a.exam_id)
                entry["items"].append(f"{a.exam.title} {m.no}번")
        for n in a.notes:
            if n.cause:
                causes[n.cause] += 1
        t = taken_at(a)
        points.append(
            TrendPoint(
                attempt_id=a.id,
                exam_title=a.exam.title,
                kind=a.exam.kind,
                taken_on=kst_date(t) if t else None,
                score=score,
                total=g.total,
                grade=current_grade(a, a.exam, score),
                percentile=a.percentile,
                detailed=g.detailed,
                wrong_count=len(g.wrong) if g.detailed else None,
                areas=[AreaRow(area=k, got=v[0], total=v[1], correct=v[2], count=v[3]) for k, v in areas.items()],
            )
        )
    weak = [
        WeakUnit(unit=str(v["unit"]), exams=len(v["exams"]), items=list(v["items"]))
        for v in unit_hits.values()
        if len(v["exams"]) >= 2
    ]
    weak.sort(key=lambda w: (-w.exams, -len(w.items), w.unit))
    return TrendOut(
        points=points,
        by_points=[PointsRow(points=k, correct=v[0], count=v[1]) for k, v in sorted(pts.items())],
        weak_units=weak[:6],
        causes=sorted(
            [CauseCount(cause=k, label=CAUSES.get(k, k), count=v) for k, v in causes.items()],
            key=lambda c: -c.count,
        ),
    )


@router.get("/admin/students/{student_id}/mock-trend", response_model=TrendOut)
def admin_trend(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    return build_trend(db, student_id, shared_only=False)


@router.get("/students/{student_id}/mock-trend", response_model=TrendOut)
def student_trend(student_id: int, db: Session = Depends(get_db)):
    get_student_or_404(db, student_id)
    return build_trend(db, student_id, shared_only=True)


# ---------------------------------------------------------------- report block (보완 2)


class ReportMock(BaseModel):
    attempt_id: int
    exam_title: str
    taken_on: Optional[date]
    score: Optional[int]
    total: int
    grade: Optional[int]
    percentile: Optional[int]
    prev_score: Optional[int]
    prev_title: Optional[str]
    average: Optional[float]
    takers: int
    wrong: List[WrongRow]
    areas: List[AreaRow]
    teacher_note: Optional[str]
    correct_count: int = 0
    graded_count: int = 0


def report_mocks(db: Session, student_id: int, lo: datetime, hi: datetime) -> Tuple[List[ReportMock], Optional[TrendOut]]:
    """Confirmed and shared mock results taken inside a report period, plus the trend up to its end."""
    rows = (
        db.query(MockAttempt)
        .options(
            selectinload(MockAttempt.exam).selectinload(MockExam.questions),
            selectinload(MockAttempt.notes),
        )
        .filter(
            MockAttempt.student_id == student_id,
            MockAttempt.status == "confirmed",
            MockAttempt.is_shared.is_(True),
        )
        .all()
    )
    inside = [a for a in rows if taken_at(a) and lo <= taken_at(a) < hi]
    inside.sort(key=lambda a: taken_at(a))
    out = []
    for a in inside:
        r = result_view(db, a, shared_only=True)
        out.append(
            ReportMock(
                attempt_id=a.id,
                exam_title=r.exam_title,
                taken_on=r.taken_on,
                score=r.score,
                total=r.total,
                grade=r.grade,
                percentile=r.percentile,
                prev_score=r.prev_score,
                prev_title=r.prev_title,
                average=r.average,
                takers=r.takers,
                wrong=r.wrong,
                areas=r.areas,
                teacher_note=r.teacher_note,
                correct_count=r.correct_count,
                graded_count=r.graded_count,
            )
        )
    trend = build_trend(db, student_id, shared_only=True, until=hi) if out else None
    return out, trend
