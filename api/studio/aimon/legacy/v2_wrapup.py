"""AIMON 2.1 — 수업 마무리: 리포트 + 비공개 메모 + 숙제를 한 화면에서, 한 번에.

Flow (each step reuses what 2.0 already has):
1. GET   /v2/admin/lessons/{id}/wrapup         학생·지난 수업·남은 숙제·다음 수업 + 저장된 초안
2. PUT   /v2/admin/lessons/{id}/wrapup         자동 저장 (원문 → LessonNote.raw_memo, 리포트 초안)
   POST  /v2/admin/lessons/{id}/wrapup/files    파일은 고르는 즉시 저장 (숙제 가져오기 초안에)
3. POST  /v2/admin/lessons/{id}/wrapup/analyze  나누기: 표시가 있는 줄·숙제 줄은 파서, 남은 글만 Gemini
   (v2_ai 수업 정리와 같은 지시·검증). 숙제는 과제 일괄 등록 분석 (FIX/PATCH 파일 이름, 중복 확인).
4. POST  /v2/admin/lessons/{id}/wrapup/refine   "잘한 점에 … 추가", "이해도 4", "숙제 마감 금요일" …
5. POST  /v2/admin/lessons/{id}/wrapup/publish  리포트 저장(공개/비공개) + 숙제 만들기 + 기존 과제 연결,
   한 트랜잭션. 비공개 메모는 학생·학부모 화면에 절대 나가지 않아요 (LessonFeedback.private_memo).
Nothing is lost: the 원문 is saved as typed, files as attached, and AI failure keeps both.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import datetime, timedelta
from typing import Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel
from ..orm import Session

from . import ai_gemini
from . import assign_parse as P
from . import wrapup_parse as W
from .database import get_db
from .models import Student
from .models_assign_import import AssignmentImport, AssignmentImportFile
from .models_plus import AiRun, LessonNote
from .models_v2 import Assignment, Lesson, LessonFeedback
from .models_wrapup import LessonWrapup
from .v2 import KST, aware, kst_date, now_utc, to_utc
from .v2_assignment_import import (
    MAX_FILES,
    CommitIn,
    DraftOut,
    Row,
    create_rows,
    draft_out,
    fresh_stages,
    get_draft,
    next_lesson_at,
    read_image,
    start,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v2", tags=["v2-wrapup"])
REPORT_PROMPT_VERSION = "lesson-v4-cls"  # <= math_v2_ai_runs.prompt_version VARCHAR(20)

FIELD_RX = {k: rx for k, rx in W.LABELS if k in W.FIELDS}
FIELD_LABEL = {"topics": "오늘 수업", "good": "잘한 점", "fix": "보완할 점", "next_prep": "다음 수업 준비", "private_memo": "비공개 메모"}
REPORT_CATEGORIES = ("topics", "good", "fix", "next_prep")
REPORT_CLASSIFY_INSTRUCTION = """너는 수업 피드백 원문을 분류하는 도구다. 문장을 쓰거나 고치지 마.
입력은 id와 원문이 고정된 줄 목록이다. 각 줄을 가장 알맞은 topics, good, fix, next_prep 중 하나로 분류하고 해당 id만 반환해.
모든 id를 정확히 한 번만 분류해. 문장 순서, 제목, 번호, 불릿, 설명, 학습 방법, 행동 지침, 수치와 조건은 서버가 원문 그대로 보존한다.
요약, 생략, 합치기, 바꾸기, 새 내용 생성은 하지 마. JSON은 id 목록만 담아."""
REPORT_CLASSIFY_SCHEMA = {
    "type": "object",
    "properties": {
        key: {
            "type": "array",
            "description": f"{FIELD_LABEL[key]}에 속하는 원문 줄의 id 목록. 원문은 수정하지 않는다.",
            "items": {"type": "integer"},
        }
        for key in REPORT_CATEGORIES
    },
    "required": list(REPORT_CATEGORIES),
}


class Report(BaseModel):
    topics: str = ""
    good: str = ""
    fix: str = ""
    next_prep: str = ""
    understanding: Optional[int] = None
    wrong_items: List[str] = []
    private_memo: str = ""  # 관리자만
    sources: Dict[str, str] = {}  # field -> text | ai | before


class PrevLesson(BaseModel):
    id: int
    date: str
    title: str
    topics: Optional[str]
    next_prep: Optional[str]
    fix: Optional[str]


class OpenHomework(BaseModel):
    id: int
    title: str
    due_at: Optional[datetime]
    status: str
    from_last_lesson: bool
    this_lesson: bool


class LessonInfo(BaseModel):
    id: int
    student_id: int
    student_name: str
    grade: str
    date: str
    starts_at: datetime
    ends_at: datetime
    subject: str
    title: str
    session_no: Optional[int]


class WrapupOut(BaseModel):
    lesson: LessonInfo
    prev: Optional[PrevLesson]
    homework: List[OpenHomework]  # 아직 안 끝난 숙제 (이 수업·지난 수업 표시)
    next_lesson_at: Optional[datetime]
    raw_text: str
    report: Report
    notes: List[str]
    status: str  # draft | analyzed | saved | published
    published: bool  # 학생·학부모에게 보낸 리포트가 있는지
    draft: Optional[DraftOut]  # 숙제 (과제 일괄 등록 초안: 파일·줄·분석 상태)
    ai_enabled: bool
    updated_at: Optional[datetime]


# ---------------------------------------------------------------- helpers


def jload(v, default):
    try:
        return json.loads(v) if v else default
    except ValueError:
        return default


def get_lesson(db: Session, lesson_id: int) -> Lesson:
    lesson = db.query(Lesson).filter(Lesson.id == lesson_id).first()
    if lesson is None:
        raise HTTPException(status_code=404, detail="수업을 찾을 수 없어요.")
    return lesson


def get_wrapup(db: Session, lesson: Lesson, create: bool = False) -> Optional[LessonWrapup]:
    w = db.query(LessonWrapup).filter(LessonWrapup.lesson_id == lesson.id).first()
    if w is None and create:
        w = LessonWrapup(lesson_id=lesson.id, status="draft")
        db.add(w)
        db.flush()
    return w


def get_note(db: Session, lesson_id: int, create: bool = False) -> Optional[LessonNote]:
    n = db.query(LessonNote).filter(LessonNote.lesson_id == lesson_id).first()
    if n is None and create:
        n = LessonNote(lesson_id=lesson_id)
        db.add(n)
    return n


def report_from_feedback(lesson: Lesson, fb: Optional[LessonFeedback]) -> Report:
    if fb is None:
        return Report(topics=lesson.topics or "")
    return Report(
        topics=lesson.topics or "", good=fb.good or "", fix=fb.fix or "", next_prep=fb.next_prep or "",
        understanding=fb.understanding, wrong_items=[w for w in (fb.wrong_items or "").split(",") if w.strip()],
        private_memo=fb.private_memo or "", sources={k: "before" for k in ("good", "fix", "next_prep", "private_memo") if getattr(fb, k)},
    )


def ensure_import(db: Session, lesson: Lesson, w: LessonWrapup) -> AssignmentImport:
    d = db.query(AssignmentImport).filter(AssignmentImport.id == w.import_id).first() if w.import_id else None
    if d is None or d.status == "done":
        d = AssignmentImport(student_id=lesson.student_id, status="draft", source_text=None, items="[]",
                             stages=json.dumps(fresh_stages(), ensure_ascii=False))
        db.add(d)
        db.flush()
        w.import_id = d.id
    return d


def out(db: Session, lesson: Lesson) -> WrapupOut:
    student = db.query(Student).filter(Student.id == lesson.student_id).first()
    w = get_wrapup(db, lesson)
    note = get_note(db, lesson.id)
    fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson.id).first()
    prev = (db.query(Lesson).filter(Lesson.student_id == lesson.student_id, Lesson.starts_at < lesson.starts_at)
            .order_by(Lesson.starts_at.desc()).first())
    prev_fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == prev.id).first() if prev else None
    open_hw = [a for a in db.query(Assignment).filter(Assignment.student_id == lesson.student_id).order_by(Assignment.due_at).all()
               if a.status != "done" and a.cancelled_at is None]
    open_hw += [a for a in db.query(Assignment).filter(Assignment.lesson_id == lesson.id).all() if a not in open_hw and a.cancelled_at is None]
    d = db.query(AssignmentImport).filter(AssignmentImport.id == w.import_id).first() if w and w.import_id else None
    d = get_draft(db, d.id) if d is not None else None
    report = Report(**jload(w.report_json, {})) if w and w.report_json else report_from_feedback(lesson, fb)
    day = kst_date(lesson.starts_at)
    return WrapupOut(
        lesson=LessonInfo(id=lesson.id, student_id=lesson.student_id, student_name=student.name if student else "", grade=student.grade if student else "",
                          date=f"{day.month}/{day.day}({'월화수목금토일'[day.weekday()]})", starts_at=aware(lesson.starts_at), ends_at=aware(lesson.ends_at),
                          subject=lesson.subject, title=lesson.title, session_no=lesson.session_no),
        prev=None if prev is None else PrevLesson(
            id=prev.id, date=f"{kst_date(prev.starts_at).month}/{kst_date(prev.starts_at).day}", title=prev.title, topics=prev.topics,
            next_prep=prev_fb.next_prep if prev_fb else None, fix=prev_fb.fix if prev_fb else None),
        homework=[OpenHomework(id=a.id, title=a.title, due_at=aware(a.due_at) if a.due_at else None, status=a.status,
                               from_last_lesson=bool(prev and a.lesson_id == prev.id), this_lesson=a.lesson_id == lesson.id) for a in open_hw[:30]],
        next_lesson_at=next_lesson_at(db, lesson.student_id),
        raw_text=(note.raw_memo if note and note.raw_memo else ""),
        report=report,
        notes=jload(w.notes, []) if w else [],
        status=w.status if w else "draft",
        published=bool(fb and fb.is_published),
        draft=draft_out(db, d) if d is not None else None,
        ai_enabled=ai_gemini.enabled(),
        updated_at=aware(w.updated_at) if w and w.updated_at else None,
    )


# ---------------------------------------------------------------- read / autosave / files


@router.get("/admin/lessons/{lesson_id}/wrapup", response_model=WrapupOut)
def admin_wrapup(lesson_id: int, db: Session = Depends(get_db)):
    return out(db, get_lesson(db, lesson_id))


class SaveIn(BaseModel):
    raw_text: Optional[str] = None
    report: Optional[Report] = None


@router.put("/admin/lessons/{lesson_id}/wrapup", response_model=WrapupOut)
def admin_wrapup_save(lesson_id: int, payload: SaveIn, db: Session = Depends(get_db)):
    """자동 저장. 원문은 수업 기록의 원문 메모와 같은 곳에 저장돼요."""
    lesson = get_lesson(db, lesson_id)
    if payload.raw_text is not None:
        note = get_note(db, lesson_id, create=True)
        note.raw_memo = payload.raw_text or None
    if payload.report is not None:
        w = get_wrapup(db, lesson, create=True)
        w.report_json = payload.report.model_dump_json()
        if w.status == "published":
            w.status = "saved"
    db.commit()
    return out(db, lesson)


@router.post("/admin/lessons/{lesson_id}/wrapup/files", response_model=WrapupOut)
async def admin_wrapup_files(lesson_id: int, files: List[UploadFile] = File(...), db: Session = Depends(get_db)):
    """고르는 즉시 저장: 화면을 닫아도 붙인 파일이 남아요."""
    lesson = get_lesson(db, lesson_id)
    w = get_wrapup(db, lesson, create=True)
    d = ensure_import(db, lesson, w)
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="나누는 중이에요. 끝난 뒤에 파일을 더 붙여 주세요.")
    files = [f for f in files if f.filename]
    if len(d.files) + len(files) > MAX_FILES:
        raise HTTPException(status_code=422, detail=f"파일은 {MAX_FILES}개까지 붙일 수 있어요.")
    for f in files:
        ctype, data = await read_image(f)
        d.files.append(AssignmentImportFile(file_name=(f.filename or "file")[:200], content_type=ctype, size=len(data), sha256=hashlib.sha256(data).hexdigest()))
        d.files[-1].data = data
    db.commit()
    return out(db, lesson)


@router.delete("/admin/lessons/{lesson_id}/wrapup/files/{file_id}", response_model=WrapupOut)
def admin_wrapup_file_remove(lesson_id: int, file_id: int, db: Session = Depends(get_db)):
    lesson = get_lesson(db, lesson_id)
    w = get_wrapup(db, lesson)
    d = db.query(AssignmentImport).filter(AssignmentImport.id == (w.import_id if w else None)).first()
    f = next((x for x in (d.files if d else []) if x.id == file_id), None)
    if f is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    if d.status in ("analyzing", "done"):
        raise HTTPException(status_code=409, detail="지금은 뺄 수 없어요.")
    rows = jload(d.items, [])
    for r in rows:
        r["files"] = [x for x in r.get("files") or [] if x != file_id]
    d.items = json.dumps(rows, ensure_ascii=False)
    d.files.remove(f)
    db.commit()
    return out(db, lesson)


# ---------------------------------------------------------------- analyze


def classify_report_lines(db: Session, lesson: Lesson, lines: List[str]) -> tuple[dict, List[str]]:
    """AI assigns source-line ids only. The report content always comes from the teacher's text."""
    source = [{"id": i, "text": line} for i, line in enumerate(lines)]
    data = {"lines": source}
    model = ai_gemini.model_name()
    input_hash = hashlib.sha256(json.dumps(
        {"version": REPORT_PROMPT_VERSION, "model": model, "lines": source}, ensure_ascii=False, sort_keys=True
    ).encode("utf-8")).hexdigest()
    since = now_utc() - timedelta(days=30)
    hit = next((r for r in db.query(AiRun).filter(
        AiRun.purpose == "lesson_report_edit", AiRun.input_hash == input_hash, AiRun.status == "ok"
    ).order_by(AiRun.id.desc()).all() if aware(r.created_at) >= since), None)
    run = None
    if hit:
        raw = jload(hit.output_json, {})
        cached_from_id = hit.id
        result_model = model
        status = "cached"
        result = {key: raw.get(key, []) for key in REPORT_CATEGORIES}
        warnings = []
    else:
        res = ai_gemini.generate_json(
            REPORT_CLASSIFY_INSTRUCTION, data, REPORT_CLASSIFY_SCHEMA,
            max_output_tokens=4096, purpose="lesson_report_edit",
        )
        result_model = res.model
        cached_from_id = None
        status = "ok" if res.ok else "error"
        result = res.data if res.ok and isinstance(res.data, dict) else {}
        warnings = [] if res.ok else ["AI 분류에 실패해 원문 줄은 '오늘 수업'에 그대로 보존했어요."]
        run = AiRun(
            purpose="lesson_report_edit", lesson_id=lesson.id, input_hash=input_hash,
            prompt_version=REPORT_PROMPT_VERSION, model=result_model, status=status,
            cached_from_id=cached_from_id, input_json=json.dumps(data, ensure_ascii=False),
            input_tokens=res.input_tokens, output_tokens=res.output_tokens,
            thinking_tokens=res.thinking_tokens,
            cost_usd=ai_gemini.cost_usd(res.input_tokens, res.output_tokens, res.thinking_tokens),
            latency_ms=res.latency_ms,
            output_json=json.dumps(result, ensure_ascii=False) if res.ok else None,
            error=None if res.ok else f"[{res.code}] {res.error or '실패'}"[:300],
        )

    # Validate the model output as a partition. Unknown/duplicate ids are ignored;
    # every missing source line falls back verbatim into topics.
    assigned: Dict[int, str] = {}
    for key in REPORT_CATEGORIES:
        values = result.get(key, [])
        if not isinstance(values, list):
            continue
        for value in values:
            if type(value) is not int or value < 0 or value >= len(lines):
                warnings.append(f"{FIELD_LABEL[key]}의 알 수 없는 줄 id를 무시했어요.")
                continue
            if value in assigned:
                warnings.append(f"중복 분류된 원문 줄 {value + 1}은 한 번만 보존했어요.")
                continue
            assigned[value] = key
    for i in range(len(lines)):
        if i not in assigned:
            assigned[i] = "topics"
            warnings.append(f"분류 응답에서 빠진 원문 줄 {i + 1}은 '오늘 수업'에 그대로 보존했어요.")
    buckets = {key: [lines[i] for i in range(len(lines)) if assigned.get(i) == key] for key in REPORT_CATEGORIES}
    if run is not None:
        run.warnings = json.dumps(sorted(set(warnings)), ensure_ascii=False)
        db.add(run)
    if hit:
        db.add(AiRun(
            purpose="lesson_report_edit", lesson_id=lesson.id, input_hash=input_hash,
            prompt_version=REPORT_PROMPT_VERSION, model=result_model, status="cached",
            cached_from_id=hit.id, output_json=json.dumps(result, ensure_ascii=False),
            warnings=json.dumps(sorted(set(warnings)), ensure_ascii=False),
        ))
    return buckets, sorted(set(warnings))


def join(*parts: str) -> str:
    return "\n".join(p.strip() for p in parts if p and p.strip())


class AnalyzeIn(BaseModel):
    raw_text: str
    use_ai: bool = True


@router.post("/admin/lessons/{lesson_id}/wrapup/analyze", response_model=WrapupOut)
def admin_wrapup_analyze(lesson_id: int, payload: AnalyzeIn, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Never makes or sends anything: it fills the 리포트 draft and starts the 숙제 analysis."""
    lesson = get_lesson(db, lesson_id)
    text = payload.raw_text
    note = get_note(db, lesson_id, create=True)
    note.raw_memo = text or None
    w = get_wrapup(db, lesson, create=True)
    fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson.id).first()
    before = Report(**jload(w.report_json, {})) if w.report_json else report_from_feedback(lesson, fb)
    s = W.split(text)
    notes: List[str] = []
    rep = Report(understanding=s.understanding or before.understanding, wrong_items=s.wrong_items or before.wrong_items)
    for k in W.FIELDS:
        v = s.text(k)
        if v:
            setattr(rep, k, v)
            rep.sources[k] = "text"

    homework = list(s.homework)
    private_lines = [ln for ln in s.fields["private_memo"] if ln]
    for k in ("topics", "good", "fix", "next_prep"):
        value = getattr(rep, k)
        safe, sensitive = [], []
        for ln in value.splitlines():
            (sensitive if W.SENSITIVE.search(ln) else safe).append(ln)
        if sensitive:
            setattr(rep, k, "\n".join(safe))
            private_lines.extend(sensitive)
    rep.private_memo = join(*dict.fromkeys([rep.private_memo, *private_lines]))
    # AI may classify unlabeled public source lines, but it never rewrites any text.
    # Explicitly labeled sections have already been placed verbatim above.
    sensitive_loose = [ln for ln in s.loose if W.SENSITIVE.search(ln)]
    if sensitive_loose:
        rep.private_memo = join(rep.private_memo, *sensitive_loose)
    public_lines = [ln for ln in s.loose if ln not in sensitive_loose]
    if public_lines:
        buckets = {key: [] for key in REPORT_CATEGORIES}
        if payload.use_ai and ai_gemini.enabled():
            buckets, warns = classify_report_lines(db, lesson, public_lines)
            notes += warns
        else:
            buckets["topics"] = public_lines
            notes.append("AI 없이 나눴어요. 표시 없는 글은 '오늘 수업'에, 상담·가정 이야기는 비공개 메모에 넣었어요. 필요하면 옮겨 주세요.")
        for key in REPORT_CATEGORIES:
            if buckets[key]:
                setattr(rep, key, join(getattr(rep, key), *buckets[key]))
                rep.sources[key] = rep.sources.get(key) or "text"
    # For blank/legacy calls only, retain saved report fields. A nonempty original
    # is authoritative for regeneration, so generated-only content cannot leak in.
    for k in W.FIELDS:
        if not text.strip() and not getattr(rep, k) and getattr(before, k):
            setattr(rep, k, getattr(before, k))
            rep.sources[k] = rep.sources.get(k) or before.sources.get(k, "before")

    d = None
    if homework or (w.import_id and db.query(AssignmentImportFile).filter(AssignmentImportFile.import_id == w.import_id).count()):
        d = ensure_import(db, lesson, w)
        # Homework extraction is independent from report classification. Keep each
        # source item separate and let the established importer parse/expand it.
        d.source_text = "\n".join(h.strip() for h in homework if h.strip())[:50_000] or None
        db.commit()
        start(db, d, tasks, use_ai=payload.use_ai)
    w.report_json = rep.model_dump_json()
    w.notes = json.dumps(list(dict.fromkeys(notes)), ensure_ascii=False)
    w.status = "analyzed"
    db.commit()
    return out(db, lesson)


# ---------------------------------------------------------------- refine


REFINE_SCHEMA = {
    "type": "object",
    "properties": {k: {"type": "string"} for k in ("topics", "good", "fix", "next_prep", "private_memo")},
    "required": ["topics", "good", "fix", "next_prep", "private_memo"],
}
REFINE_INSTRUCTION = (
    "너는 수학 과외 리포트 초안을 선생님 지시대로 고치는 도구다. report의 각 칸을 instruction에 맞게 고쳐서 같은 형식으로 돌려줘. "
    "지시한 칸만 편집하고 관계없는 칸은 글자 하나 바꾸지 마. 새 사실·숫자를 만들지 마. 상담·가정 이야기는 private_memo에만. "
    "요약하거나 내용을 생략하지 말고 원래 의미와 정보를 모두 보존해. 자연스러운 문장과 소제목으로 다듬되 분량을 줄이지 마."
)


class RefineIn(BaseModel):
    instruction: str
    report: Report


class RefineOut(BaseModel):
    report: Report
    message: str
    publish: Optional[bool] = None
    due_at: Optional[datetime] = None  # "숙제 마감 금요일까지": apply to the 숙제 rows


@router.post("/admin/lessons/{lesson_id}/wrapup/refine", response_model=RefineOut)
def admin_wrapup_refine(lesson_id: int, payload: RefineIn, db: Session = Depends(get_db)):
    """말로 고치기. 표시한 칸·이해도·공개 여부·숙제 마감은 바로, 나머지는 AI가 (있을 때)."""
    lesson = get_lesson(db, lesson_id)
    text = payload.instruction.strip()
    if not text:
        raise HTTPException(status_code=422, detail="고칠 내용을 써 주세요.")
    rep = payload.report.model_copy(deep=True)
    done: List[str] = []
    publish = None
    due_at = None
    rest_lines = []
    for line in text.splitlines():
        ln = line.strip()
        if not ln:
            continue
        if re.search(r"(공개\s*(하지\s*마|안\s*함|안\s*해)|비공개로|보내지\s*마|나만\s*보게)", ln) and not re.search(r"메모", ln):
            publish, _ = False, done.append("학생·학부모에게 보내지 않게 했어요")
            continue
        if re.search(r"^(공개|보내|학부모(?:에게|한테)?\s*(?:보내|공개))", ln):
            publish, _ = True, done.append("학생·학부모에게 보내게 했어요")
            continue
        if re.search(r"숙제|과제", ln) and P.has_due_words(ln):
            due, word = P.resolve_due_ctx(ln, datetime.now(KST).date(), next_lesson_at(db, lesson.student_id))
            if due:
                due_at = due
                done.append(f"숙제 마감을 {word}로")
                continue
        mu = W.UNDERSTANDING.match(ln)
        if mu:
            rep.understanding = int(mu.group(1))
            done.append(f"이해도 {mu.group(1)}")
            continue
        hit = False
        for k, rx in FIELD_RX.items():
            if re.match(r"^\s*(?:" + rx + r")\s*(?:은|는|을|를)?\s*(?:다\s*)?(?:지워|빼|비워|없애)", ln):
                setattr(rep, k, "")
                done.append(f"{FIELD_LABEL[k]} 비움")
                hit = True
            else:
                m = re.match(r"^\s*(?:" + rx + r")\s*에(?:다|다가)?\s+(.+?)\s*(?:을|를|도)?\s*(?:추가|더\s*넣어|덧붙여|넣어)\S*\s*$", ln)
                if m:
                    setattr(rep, k, join(getattr(rep, k), m.group(1)))
                    done.append(f"{FIELD_LABEL[k]}에 추가")
                    hit = True
            if hit:
                rep.sources[k] = "text"
                break
        if hit:
            continue
        key, rest = W._label(ln)
        if key in W.FIELDS and rest:
            setattr(rep, key, rest)
            done.append(f"{FIELD_LABEL[key]} 바꿈")
            rep.sources[key] = "text"
            continue
        rest_lines.append(ln)

    if rest_lines:
        if not ai_gemini.enabled():
            raise HTTPException(status_code=422, detail="이 말은 AI 없이 못 알아들어요. '잘한 점: …'처럼 칸 이름을 붙여 주세요.")
        cur = {k: getattr(rep, k) for k in W.FIELDS}
        res = ai_gemini.generate_json(REFINE_INSTRUCTION, {"report": cur, "instruction": "\n".join(rest_lines)}, REFINE_SCHEMA, purpose="lesson_refine")
        db.add(AiRun(purpose="lesson", lesson_id=lesson.id, input_hash=hashlib.sha256(json.dumps([cur, rest_lines], ensure_ascii=False).encode()).hexdigest(),
                     prompt_version="refine-1", model=res.model, status="ok" if res.ok else "error", input_tokens=res.input_tokens,
                     output_tokens=res.output_tokens, thinking_tokens=res.thinking_tokens,
                     cost_usd=ai_gemini.cost_usd(res.input_tokens, res.output_tokens, res.thinking_tokens), latency_ms=res.latency_ms,
                     output_json=json.dumps(res.data, ensure_ascii=False) if res.ok else None, error=None if res.ok else (res.error or "")[:300]))
        db.commit()
        if not res.ok:
            raise HTTPException(status_code=502, detail=f"{res.error} 리포트는 그대로예요.")
        for k in W.FIELDS:
            v = str((res.data or {}).get(k) or "").strip()
            if v != getattr(rep, k):
                setattr(rep, k, v)
                rep.sources[k] = "ai"
                done.append(f"{FIELD_LABEL[k]} 고침")
    w = get_wrapup(db, lesson, create=True)
    w.report_json = rep.model_dump_json()
    db.commit()
    return RefineOut(report=rep, message=(", ".join(dict.fromkeys(done)) or "바뀐 게 없어요") + ".", publish=publish, due_at=due_at)


# ---------------------------------------------------------------- publish


class PublishIn(BaseModel):
    report: Report
    publish: bool = True  # 학생·학부모 공개
    items: List[Row] = []  # 숙제 rows from the review (include = 새로 만들기)
    common_due_at: Optional[datetime] = None
    link_ids: List[int] = []  # 이미 있는 과제: 새로 만들지 않고 이 수업에 연결


class PublishOut(BaseModel):
    message: str
    created_ids: List[int]
    linked_ids: List[int]
    published: bool


@router.post("/admin/lessons/{lesson_id}/wrapup/publish", response_model=PublishOut)
def admin_wrapup_publish(lesson_id: int, payload: PublishIn, db: Session = Depends(get_db)):
    """리포트 저장·공개 + 숙제 만들기 + 기존 과제 연결을 한 번에. 하나라도 안 되면 아무것도 바뀌지 않아요."""
    lesson = get_lesson(db, lesson_id)
    w = get_wrapup(db, lesson, create=True)
    r = payload.report
    if r.understanding is not None and not 1 <= r.understanding <= 5:
        raise HTTPException(status_code=422, detail="이해도는 1부터 5까지예요.")
    created: List[int] = []
    filled: List[str] = []
    linked: List[int] = []
    try:
        fb = db.query(LessonFeedback).filter(LessonFeedback.lesson_id == lesson.id).first()
        if fb is None:
            fb = LessonFeedback(lesson_id=lesson.id)
            db.add(fb)
        fb.good = r.good.strip() or None
        fb.fix = r.fix.strip() or None
        fb.next_prep = r.next_prep.strip() or None
        fb.understanding = r.understanding
        fb.wrong_items = ",".join(x.strip() for x in r.wrong_items if x.strip())[:200] or None
        fb.private_memo = r.private_memo.strip() or None
        fb.is_published = payload.publish
        if r.topics.strip():
            # Legacy VARCHAR(300) may count UTF-8 bytes under SQL_ASCII.
            encoded = r.topics.strip().encode("utf-8")
            safe_topics = encoded[:300].decode("utf-8", errors="ignore")
            lesson.topics = safe_topics
        if any(x.include for x in payload.items):
            if not w.import_id:
                raise HTTPException(status_code=409, detail="숙제 목록이 없어요. 다시 나눠 주세요.")
            d = get_draft(db, w.import_id)
            if d.status == "done":
                filled.append("숙제는 이미 냈던 그대로 두고")  # 리포트만 다시 저장
            else:
                created, filled = create_rows(db, d, CommitIn(items=payload.items, common_due_at=payload.common_due_at, lesson_id=lesson.id))
        for aid in dict.fromkeys(payload.link_ids):
            a = db.query(Assignment).filter(Assignment.id == aid).first()
            if a is None or a.student_id != lesson.student_id:
                raise HTTPException(status_code=422, detail="이 학생의 과제만 연결할 수 있어요.")
            if a.lesson_id is None:
                a.lesson_id = lesson.id
            linked.append(aid)
        w.report_json = r.model_dump_json()
        w.status = "published" if payload.publish else "saved"
        w.published_at = now_utc() if payload.publish else w.published_at
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.exception("lesson wrapup %s publish failed", lesson_id)
        raise HTTPException(status_code=500, detail=f"저장하다 문제가 생겼어요 ({type(exc).__name__}). 아무것도 바뀌지 않았어요.")
    bits = ["리포트를 " + ("학생·학부모에게 보냈어요" if payload.publish else "저장했어요 (공개 안 함)")]
    if created:
        bits.append(f"숙제 {len(created)}개를 냈어요")
    if linked:
        bits.append(f"이미 있던 과제 {len(linked)}개를 이 수업에 연결했어요")
    msg = ", ".join(bits) + "." + (f" ({', '.join(filled)} 넣었어요.)" if filled else "")
    return PublishOut(message=msg, created_ids=created, linked_ids=linked, published=payload.publish)
