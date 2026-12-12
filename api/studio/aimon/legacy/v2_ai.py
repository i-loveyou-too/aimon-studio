"""AIMON 2.0 — lesson 원문 메모, lesson↔모의고사 links, and Gemini suggestions (/v2/...).

Division of labour (token budget):
- Code and the DB do grading, statistics, exam matching and picking the relevant facts.
- Gemini gets one compact JSON and returns every category in a single structured answer.
- Answers are checked against the facts that were sent; nothing is saved or published by the AI.
  The teacher applies suggestions one by one in the existing feedback form, then saves as usual.
"""

import hashlib
import json
import re
from datetime import datetime, timedelta
from typing import Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from ..orm import Session, selectinload

from . import ai_gemini
from .database import get_db
from .models_mock import MockAttempt, MockExam, MockFile
from .models_plus import AiRun, LessonMock, LessonNote
from .models_v2 import Lesson
from .v2 import KST, aware, get_student_or_404, kst_date, now_utc
from .v2_fixpatch import next_numbers
from .models_mock import MockTask
from .v2_mock import CAUSES, AdminAttemptRow, admin_row, current_grade, current_score, exam_stats, grade_attempt

router = APIRouter(prefix="/v2", tags=["v2-ai"])

PROMPT_VERSION = "lesson-v3-ed-hw"  # AiRun.prompt_version is VARCHAR(20)
CACHE_DAYS = 30
MAX_NOTE_IMAGES = 3
MAX_IMAGE_BYTES = 4 * 1024 * 1024

INSTRUCTION = """너는 선생님이 쓴 수업 메모를 학생에게 전달할 수 있는 수업 리포트로 편집하는 편집자야. 요약자가 아니야.
규칙:
1. memo와 exams에 있는 정보·의미를 전부 보존해. 중요한 사실, 이유, 풀이 순서, 행동 지침, 강조, 개별 피드백을 임의로 생략·축약·합치지 마.
2. 원문에 제목·번호·불릿·항목 구분·줄바꿈이 이미 있으면 그대로 유지하고, 항목별 분류만 해. 정리되지 않은 문장에 한해서 맞춤법과 문장을 다듬고 필요한 소제목을 붙여.
3. 허용되는 작업은 오탈자 수정, 문장 정돈, 항목 분류, 가독성 개선뿐이야. 이미 정돈된 문장을 다른 표현으로 바꾸거나 원문보다 짧게 만들지 마.
4. 원문에 없는 수업 내용, 평가, 조언, 점수, 등급, 문항 번호, 시험 정보를 만들지 마. 수치와 범위는 원문 및 exams 자료를 그대로 보존해.
5. report 각 칸은 원문의 해당 내용을 모두 포함해. 원문에 근거가 없을 때만 비워.
6. 상담, 가정 사정, 건강, 다른 학생 이야기처럼 공개하면 안 되는 내용은 private_memo에만 넣어.
7. assignments에는 원문에 명시된 과제만 포함하고, 서로 독립적으로 할 과제는 한 문장이어도 항목별로 분리해. 모의고사 회차 범위(예: 7~10회)나 열거(예: 7회, 8회, 9회, 10회)는 회차별 항목으로 나눠.
   회차·범위·문항 수·기한은 정확히 보존하고, '10회까지'·'30번까지'는 학습 범위이지 마감일이 아니야. 명시되지 않은 마감이나 과제는 만들지 마.
   모의고사, FIX, PATCH라고 분명히 쓰인 경우에만 해당 종류로 쓰고 불명확하면 NONE(일반 과제)으로 둬. FIX/PATCH라면 name에도 원문에 있는 표기를 포함해.
   등록된 교재·시험지와 맞출 수 있도록 원문 이름을 유지해.
8. exams[].questions와 assignments[].questions에는 실제 자료와 원문에 있는 문항 번호만.
9. wrong_items는 원문에 적힌 교재·학습지 틀린 문항 번호만."""

SCHEMA = {
    "type": "object",
    "properties": {
        "topics": {"type": "string", "description": "원문의 모든 수업 내용과 지침을 빠짐없이 보존. 제목, 번호, 불릿, 순서, 수치, 조건도 유지하며 요약 금지."},
        "good": {"type": "string", "description": "원문의 모든 칭찬·개별 피드백을 빠짐없이 보존. 요약, 생략, 합치기 금지."},
        "fix": {"type": "string", "description": "원문의 모든 보완 지점, 풀이 순서, 구체적인 행동 지침과 조건을 빠짐없이 보존. 요약 금지."},
        "next_prep": {"type": "string", "description": "원문의 모든 다음 수업 준비 지침을 횟수·범위·문항 수·조건 포함해 그대로 보존. 요약 금지."},
        "wrong_items": {"type": "array", "items": {"type": "string"}},
        "private_memo": {"type": "string", "description": "공개하면 안 되는 원문 정보 전부를 보존. 수업 피드백이나 숙제를 섞거나 요약하지 않음."},
        "exams": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "attempt_id": {"type": "integer"},
                    "feedback": {"type": "string"},
                    "questions": {"type": "array", "items": {"type": "integer"}},
                    "evidence": {"type": "string"},
                },
                "required": ["attempt_id", "feedback", "questions"],
            },
        },
        "assignments": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "series": {"type": "string", "enum": ["FIX", "PATCH", "NONE"]},
                    "name": {"type": "string"},
                    "reason": {"type": "string"},
                    "attempt_id": {"type": "integer"},
                    "questions": {"type": "array", "items": {"type": "integer"}},
                },
                "required": ["series", "name", "reason"],
            },
        },
    },
    "required": ["topics", "good", "fix", "next_prep", "wrong_items", "private_memo", "exams", "assignments"],
}


# ---------------------------------------------------------------- helpers


def get_lesson_or_404(db: Session, lesson_id: int) -> Lesson:
    lesson = db.query(Lesson).filter(Lesson.id == lesson_id).first()
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    return lesson


def norm(text: str) -> str:
    return re.sub(r"[\s·.,()\-_/]", "", (text or "")).lower()


def title_keys(title: str) -> List[str]:
    """'실전 모의고사 2회' -> ['실전모의고사2회', '실모2회']; '2025 6월 평가원' -> [..., '6월평가원', '6모', '6평']"""
    n = norm(title)
    keys = {n, n.replace("실전모의고사", "실모")}
    m = re.search(r"(\d{1,2})월(평가원|모평)", n)
    if m:
        keys |= {f"{m.group(1)}월평가원", f"{m.group(1)}모", f"{m.group(1)}평"}
    m = re.search(r"(\d{1,2})월(교육청|학평)", n)
    if m:
        keys |= {f"{m.group(1)}월교육청", f"{m.group(1)}월학평"}
    return [k for k in keys if len(k) >= 2]


MENTION = re.compile(r"(실모\s*\d+\s*회|실전\s*모의고사\s*\d+\s*회|\d{1,2}\s*월\s*(?:평가원|교육청|학평|모평)|\d{1,2}\s*[모평]\b)")


class ExamRef(BaseModel):
    text: str
    attempt_ids: List[int]  # 0 = not found, 2+ = ambiguous


def find_refs(memo: str, attempts: List[MockAttempt]) -> List[ExamRef]:
    """Code, not AI, decides which registered exam a phrase in the memo means."""
    refs: Dict[str, List[int]] = {}
    for m in MENTION.finditer(memo or ""):
        phrase = m.group(0).strip()
        key = norm(phrase)
        hits = [a.id for a in attempts if any(key == k or key in k or k.endswith(key) for k in title_keys(a.exam.title))]
        refs.setdefault(phrase, sorted(set(hits)))
    nm = norm(memo)
    for a in attempts:  # full titles written out ("2025 6월 평가원") without a short form
        if any(k in nm for k in title_keys(a.exam.title) if len(k) >= 5) and not any(a.id in v for v in refs.values()):
            refs.setdefault(a.exam.title, [a.id])
    return [ExamRef(text=t, attempt_ids=ids) for t, ids in refs.items()]


def student_attempts(db: Session, student_id: int) -> List[MockAttempt]:
    return (
        db.query(MockAttempt)
        .options(
            selectinload(MockAttempt.exam).selectinload(MockExam.questions),
            selectinload(MockAttempt.notes),
            selectinload(MockAttempt.files),
        )
        .filter(MockAttempt.student_id == student_id)
        .order_by(MockAttempt.id.desc())
        .all()
    )


def linked_ids(db: Session, lesson_id: int) -> List[int]:
    return [r.attempt_id for r in db.query(LessonMock).filter(LessonMock.lesson_id == lesson_id).order_by(LessonMock.id).all()]


def exam_facts(db: Session, a: MockAttempt) -> dict:
    """Only what the AI needs: score line and wrong questions with their 단원, 정답률 and 오답노트 gist."""
    g = grade_attempt(a.exam, a)
    score = current_score(a, g)
    stats = {s.no: s for s in exam_stats(db, a.exam).questions}
    notes = {n.no: n for n in a.notes}
    wrong = []
    for no in g.wrong:
        mark = next(m for m in g.marks if m.no == no)
        n = notes.get(no)
        gist = " / ".join(x for x in ((n.error_point if n else None), (n.right_way if n else None)) if x)
        wrong.append(
            {
                "no": no,
                "points": mark.points,
                "unit": mark.unit,
                "rate": stats[no].rate if no in stats else None,
                "cause": CAUSES.get(n.cause) if n and n.cause else None,
                "note": gist[:80] or None,
                "retry": {"ok": "혼자 맞힘", "help": "설명 필요"}.get(n.retry) if n and n.retry else None,
            }
        )
    return {
        "attempt_id": a.id,
        "title": a.exam.title,
        "score": score,
        "total": g.total,
        "question_count": len(a.exam.questions),
        "grade": current_grade(a, a.exam, score),
        "minutes": a.minutes,
        "detailed": g.detailed,
        "wrong": wrong,
    }


def build_payload(db: Session, lesson: Lesson, memo: str, attempts: List[MockAttempt]) -> dict:
    d = kst_date(lesson.starts_at)
    return {
        "lesson": {"date": f"{d.month}월 {d.day}일", "subject": lesson.subject, "title": lesson.title, "topics": lesson.topics or ""},
        "memo": memo,
        "exams": [exam_facts(db, a) for a in attempts],
        "next_numbers": next_numbers(db, lesson.student_id),
    }


def input_hash(payload: dict, model: str, image_ids: List[int]) -> str:
    raw = json.dumps({"p": payload, "v": PROMPT_VERSION, "m": model, "img": sorted(image_ids)}, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- validation


class ExamSuggestion(BaseModel):
    attempt_id: int
    exam_title: str
    feedback: str
    questions: List[int]
    evidence: Optional[str] = None
    flagged: bool = False  # mentions a number that isn't in the facts


class AssignmentSuggestion(BaseModel):
    series: Literal["FIX", "PATCH", "NONE"]
    name: str
    reason: str
    attempt_id: Optional[int] = None
    exam_title: Optional[str] = None
    questions: List[int] = []


class Suggestions(BaseModel):
    topics: str = ""
    good: str = ""
    fix: str = ""
    next_prep: str = ""
    wrong_items: List[str] = []
    private_memo: str = ""
    exams: List[ExamSuggestion] = []
    assignments: List[AssignmentSuggestion] = []


def clip(v, n=600) -> str:
    return str(v or "").strip()[:n]


def validate(raw: dict, payload: dict) -> Tuple[Suggestions, List[str]]:
    warnings: List[str] = []
    facts = {e["attempt_id"]: e for e in payload["exams"]}
    allowed = {}  # attempt_id -> unit -> numbers that the facts allow
    for e in payload["exams"]:
        allowed[e["attempt_id"]] = {
            "점": {n for n in [e["score"], e["total"]] + [w["points"] for w in e["wrong"]] if n is not None} | {2, 3, 4},
            "등급": {e["grade"]} - {None},
            "번": set(range(1, e["question_count"] + 1)),
            "분": {e["minutes"]} - {None},
            "%": {w["rate"] for w in e["wrong"]} - {None},
        }

    exams = []
    for item in raw.get("exams") or []:
        aid = item.get("attempt_id")
        if aid not in facts:
            warnings.append("연결하지 않은 시험에 대한 제안은 뺐어요.")
            continue
        fact = facts[aid]
        valid_nos = set(range(1, fact["question_count"] + 1))
        qs = [int(q) for q in item.get("questions") or [] if isinstance(q, int) and q in valid_nos]
        text = str(item.get("feedback") or "").strip()
        flagged = any(int(n) not in allowed[aid][unit] for n, unit in re.findall(r"(\d{1,3})\s*(점|등급|번|분|%)", text))
        if flagged:
            warnings.append(f"{fact['title']} 피드백에 자료에 없는 숫자가 있어요. 확인해 주세요.")
        exams.append(
            ExamSuggestion(attempt_id=aid, exam_title=fact["title"], feedback=text, questions=sorted(set(qs)),
                           evidence=str(item.get("evidence") or "").strip() or None, flagged=flagged)
        )

    assignments = []
    for item in raw.get("assignments") or []:
        series = item.get("series") if item.get("series") in ("FIX", "PATCH", "NONE") else "NONE"
        aid = item.get("attempt_id") if item.get("attempt_id") in facts else None
        limit = facts[aid]["question_count"] if aid else 0
        qs = [int(q) for q in item.get("questions") or [] if isinstance(q, int) and 0 < q <= limit]
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        assignments.append(
            AssignmentSuggestion(series=series, name=name, reason=str(item.get("reason") or "").strip(), attempt_id=aid,
                                 exam_title=facts[aid]["title"] if aid else None, questions=sorted(set(qs)))
        )

    memo_numbers = set(re.findall(r"\d+", payload["memo"]))
    wrong_items = []
    for w in raw.get("wrong_items") or []:
        w = clip(w, 10)
        if w and w in memo_numbers:
            wrong_items.append(w)
        elif w:
            warnings.append(f"메모에 없는 틀린 문항 번호({w})는 뺐어요.")

    s = Suggestions(
        topics=str(raw.get("topics") or "").strip(),
        good=str(raw.get("good") or "").strip(),
        fix=str(raw.get("fix") or "").strip(),
        next_prep=str(raw.get("next_prep") or "").strip(),
        wrong_items=wrong_items,
        private_memo=str(raw.get("private_memo") or "").strip(),
        exams=exams,
        assignments=assignments,
    )
    return s, sorted(set(warnings))


# ---------------------------------------------------------------- endpoints


class RunOut(BaseModel):
    id: int
    status: str  # ok | cached | error
    created_at: datetime
    model: str
    suggestions: Optional[Suggestions]
    warnings: List[str]
    applied: Dict[str, str]
    error: Optional[str]
    input_tokens: int
    output_tokens: int
    thinking_tokens: int
    cost_usd: float
    latency_ms: Optional[int]
    cached_from_id: Optional[int]


def run_out(r: AiRun) -> RunOut:
    def load(v, default):
        try:
            return json.loads(v) if v else default
        except ValueError:
            return default

    out = load(r.output_json, None)
    return RunOut(
        id=r.id,
        status=r.status,
        created_at=aware(r.created_at),
        model=r.model,
        suggestions=Suggestions(**out) if out else None,
        warnings=load(r.warnings, []),
        applied=load(r.applied, {}),
        error=r.error,
        input_tokens=r.input_tokens,
        output_tokens=r.output_tokens,
        thinking_tokens=r.thinking_tokens,
        cost_usd=r.cost_usd,
        latency_ms=r.latency_ms,
        cached_from_id=r.cached_from_id,
    )


class LessonAiOut(BaseModel):
    lesson_id: int
    raw_memo: str
    ai_enabled: bool
    model: str
    linked: List[AdminAttemptRow]
    candidates: List[AdminAttemptRow]  # the student's other sittings
    refs: List[ExamRef]  # exam names spotted in the memo
    has_note_images: bool
    last_run: Optional[RunOut]


def lesson_ai_out(db: Session, lesson: Lesson) -> LessonAiOut:
    student = get_student_or_404(db, lesson.student_id)
    note = db.query(LessonNote).filter(LessonNote.lesson_id == lesson.id).first()
    memo = note.raw_memo if note and note.raw_memo else ""
    attempts = student_attempts(db, lesson.student_id)
    ids = linked_ids(db, lesson.id)
    tasks = {t.assignment_id: t for t in db.query(MockTask).filter(MockTask.assignment_id.in_([a.assignment_id for a in attempts if a.assignment_id])).all()}
    names = {student.id: student.name}
    by_id = {a.id: a for a in attempts}
    last = db.query(AiRun).filter(AiRun.lesson_id == lesson.id).order_by(AiRun.id.desc()).first()
    linked = [by_id[i] for i in ids if i in by_id]
    return LessonAiOut(
        lesson_id=lesson.id,
        raw_memo=memo,
        ai_enabled=ai_gemini.enabled(),
        model=ai_gemini.model_name(),
        linked=[admin_row(a, tasks.get(a.assignment_id), names) for a in linked],
        candidates=[admin_row(a, tasks.get(a.assignment_id), names) for a in attempts if a.id not in ids],
        refs=find_refs(memo, attempts),
        has_note_images=any(f.purpose == "note" and f.content_type.startswith("image/") for a in linked for f in a.files),
        last_run=run_out(last) if last else None,
    )


@router.get("/admin/lessons/{lesson_id}/ai", response_model=LessonAiOut)
def admin_lesson_ai(lesson_id: int, db: Session = Depends(get_db)):
    return lesson_ai_out(db, get_lesson_or_404(db, lesson_id))


class MemoIn(BaseModel):
    raw_memo: str


@router.put("/admin/lessons/{lesson_id}/memo", response_model=LessonAiOut)
def admin_save_memo(lesson_id: int, payload: MemoIn, db: Session = Depends(get_db)):
    lesson = get_lesson_or_404(db, lesson_id)
    note = db.query(LessonNote).filter(LessonNote.lesson_id == lesson_id).first()
    if note is None:
        note = LessonNote(lesson_id=lesson_id)
        db.add(note)
    note.raw_memo = payload.raw_memo or None
    db.commit()
    return lesson_ai_out(db, lesson)


class LinkIn(BaseModel):
    attempt_ids: List[int]


@router.put("/admin/lessons/{lesson_id}/mocks", response_model=LessonAiOut)
def admin_link_mocks(lesson_id: int, payload: LinkIn, db: Session = Depends(get_db)):
    lesson = get_lesson_or_404(db, lesson_id)
    wanted = list(dict.fromkeys(payload.attempt_ids))
    valid = {
        a.id for a in db.query(MockAttempt).filter(MockAttempt.id.in_(wanted), MockAttempt.student_id == lesson.student_id).all()
    }
    if set(wanted) - valid:
        raise HTTPException(status_code=422, detail="이 학생의 모의고사만 연결할 수 있어요.")
    db.query(LessonMock).filter(LessonMock.lesson_id == lesson_id).delete()
    for aid in wanted:
        db.add(LessonMock(lesson_id=lesson_id, attempt_id=aid))
    db.commit()
    return lesson_ai_out(db, lesson)


class RunIn(BaseModel):
    force: bool = False  # skip the cache
    include_note_images: bool = False  # read handwritten 오답노트 photos too (costs more)


@router.post("/admin/lessons/{lesson_id}/ai/run", response_model=LessonAiOut)
def admin_run_ai(lesson_id: int, payload: RunIn, db: Session = Depends(get_db)):
    """Always answers 200 with the run recorded; a Gemini failure never breaks the lesson page."""
    lesson = get_lesson_or_404(db, lesson_id)
    note = db.query(LessonNote).filter(LessonNote.lesson_id == lesson_id).first()
    memo = (note.raw_memo if note else "") or ""
    if not memo.strip():
        raise HTTPException(status_code=422, detail="원문 메모를 먼저 적어 주세요.")
    if not ai_gemini.enabled():
        raise HTTPException(status_code=409, detail="GEMINI_API_KEY가 없어서 AI 정리를 쓸 수 없어요. 직접 쓰는 건 그대로 돼요.")

    by_id = {a.id: a for a in student_attempts(db, lesson.student_id)}
    attempts = [by_id[i] for i in linked_ids(db, lesson_id) if i in by_id]
    data = build_payload(db, lesson, memo, attempts)

    images = []
    image_ids = []
    if payload.include_note_images:
        files = [f for a in attempts for f in a.files if f.purpose == "note" and f.content_type.startswith("image/")]
        for f in files[:MAX_NOTE_IMAGES]:
            blob = db.query(MockFile).filter(MockFile.id == f.id).first().data
            if len(blob) <= MAX_IMAGE_BYTES:
                images.append((blob, f.content_type))
                image_ids.append(f.id)

    model = ai_gemini.model_name()
    h = input_hash(data, model, image_ids)
    if not payload.force:
        since = now_utc() - timedelta(days=CACHE_DAYS)
        hit = next(
            (
                r
                for r in db.query(AiRun).filter(AiRun.input_hash == h, AiRun.status == "ok").order_by(AiRun.id.desc()).all()
                if aware(r.created_at) >= since
            ),
            None,
        )
        if hit is not None:
            db.add(
                AiRun(purpose="lesson", lesson_id=lesson_id, input_hash=h, prompt_version=PROMPT_VERSION, model=model,
                      status="cached", cached_from_id=hit.id, output_json=hit.output_json, warnings=hit.warnings)
            )
            db.commit()
            return lesson_ai_out(db, lesson)

    res = ai_gemini.generate_json(INSTRUCTION, data, SCHEMA, images=images or None, purpose="lesson")
    run = AiRun(
        purpose="lesson",
        lesson_id=lesson_id,
        input_hash=h,
        prompt_version=PROMPT_VERSION,
        model=res.model,
        input_json=json.dumps(data, ensure_ascii=False),
        input_tokens=res.input_tokens,
        output_tokens=res.output_tokens,
        thinking_tokens=res.thinking_tokens,
        cost_usd=ai_gemini.cost_usd(res.input_tokens, res.output_tokens, res.thinking_tokens),
        latency_ms=res.latency_ms,
    )
    if res.ok:
        sugg, warnings = validate(res.data or {}, data)
        if res.estimated_usage:
            warnings.append("토큰 수는 글자 수로 어림했어요.")
        run.status = "ok"
        run.output_json = sugg.model_dump_json()
        run.warnings = json.dumps(warnings, ensure_ascii=False)
    else:
        run.status = "error"
        run.error = (res.error or "실패")[:300]
    db.add(run)
    db.commit()
    return lesson_ai_out(db, lesson)


class AppliedIn(BaseModel):
    keys: List[str]  # "good", "fix", "exam:12", "assignment:0" ...


@router.post("/admin/ai-runs/{run_id}/applied", response_model=RunOut)
def admin_mark_applied(run_id: int, payload: AppliedIn, db: Session = Depends(get_db)):
    run = db.query(AiRun).filter(AiRun.id == run_id).first()
    if run is None:
        raise HTTPException(status_code=404, detail="AI 기록을 찾을 수 없어요.")
    applied = json.loads(run.applied) if run.applied else {}
    stamp = now_utc().isoformat()
    for k in payload.keys:
        applied[k[:40]] = stamp
    run.applied = json.dumps(applied)
    db.commit()
    return run_out(run)


class UsageOut(BaseModel):
    since: datetime
    calls: int
    cached: int
    errors: int
    input_tokens: int
    output_tokens: int
    thinking_tokens: int
    cost_usd: float
    model: str
    price_input_per_m: float
    price_output_per_m: float


@router.get("/admin/ai-usage", response_model=UsageOut)
def admin_ai_usage(days: int = Query(30, ge=1, le=365), db: Session = Depends(get_db)):
    since = now_utc() - timedelta(days=days)
    rows = [r for r in db.query(AiRun).order_by(AiRun.id.desc()).limit(5000).all() if aware(r.created_at) >= since]
    pin, pout = ai_gemini.prices()
    return UsageOut(
        since=since,
        calls=sum(1 for r in rows if r.status != "cached"),
        cached=sum(1 for r in rows if r.status == "cached"),
        errors=sum(1 for r in rows if r.status == "error"),
        input_tokens=sum(r.input_tokens for r in rows),
        output_tokens=sum(r.output_tokens for r in rows),
        thinking_tokens=sum(r.thinking_tokens for r in rows),
        cost_usd=round(sum(r.cost_usd for r in rows), 6),
        model=ai_gemini.model_name(),
        price_input_per_m=pin,
        price_output_per_m=pout,
    )
