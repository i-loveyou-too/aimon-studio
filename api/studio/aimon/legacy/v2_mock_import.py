"""AIMON 2.0 — 시험지 가져오기, 개인 맞춤 시험지, 성적만 기록.

Flow: the teacher drops a 시험지 PDF, a 정답지·해설지 PDF and/or pasted text. Structured text
(JSON, CSV, Excel copy, markdown table, "1.③ 2.⑤" answer keys) is read by a plain parser with no
AI call. Only PDFs and free text go to Gemini (flash-lite), with a JSON schema, no solving and no
restating of the paper. Results are cached by file hash + options. The teacher edits the table,
then registers the paper (공용 or this student's own) and can hand it out in the same step.

Answers read by AI stay "확인 필요" until the teacher confirms them, and unconfirmed answers are
never used for auto grading. No student data is ever put in an AI request.
"""

from __future__ import annotations

import hashlib
import json
import logging
from datetime import date, datetime, time, timedelta
from typing import Dict, List, Literal, Optional, Tuple

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Response, UploadFile
from pydantic import BaseModel
from ..orm import Session, selectinload

from . import ai_gemini
from . import mock_parse
from .database import get_db
from .models import Student
from .models_mock import MockAttempt, MockExam, MockFile
from .models_mock_import import MockImport, MockImportFile
from .models_plus import AiRun
from .v2 import KST, MAX_FILE_BYTES, AssignmentOut, aware, get_student_or_404, now_utc
from .v2_mock import (
    build_exam,
    parse_cuts,
    ExamDetail,
    ExamIn,
    MockAssignIn,
    QuestionIO,
    admin_assign_mock,
    exam_detail,
    get_exam_or_404,
    norm_answer,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v2", tags=["v2-mock-import"])

PROMPT_VERSION = "import-2"
CACHE_DAYS = 30
MAX_TEXT = 20_000
IMPORT_MODEL_ENV = "GEMINI_IMPORT_MODEL"

STAGES = [
    ("files", "파일 확인"),
    ("parse", "표·정답표 읽기"),
    ("cache", "이전 분석 찾기"),
    ("ai", "AI 분석"),
    ("check", "결과 점검"),
]

INSTRUCTION = (
    "너는 수학 시험지 구조를 표로 옮기는 도구다. 문제를 풀지 말고, 풀이·해설·문제 원문을 출력하지 마라. "
    "정답은 정답지·해설지·텍스트에 적혀 있는 것만 쓰고, 근거가 없으면 null과 answer_source='none'을 써라. "
    "객관식 정답은 1~5 숫자로 쓴다. 배점은 시험지에 표시된 것만 쓰고 없으면 null. "
    "단원·개념·유형은 각 20자 이내로 짧게. 난이도는 하/중/상/최상 중 하나로 추정. 출처는 시험지에 명시된 경우만. "
    "only_numbers가 있으면 그 번호만 출력한다. skip_answers가 true면 answer는 모두 null로 둔다. "
    "파일마다 바로 앞에 [파일 n] 설명이 있다: 시험지에서 번호·유형·배점·단원을, 정답지·해설지에서 정답을 읽어 "
    "같은 번호 문항 하나로 합쳐라. 번호마다 한 번만 쓴다. "
    "output_schema 형식의 JSON 하나만, 들여쓰기·줄바꿈 없이 한 줄로 출력한다."
)

SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": ["string", "null"]},
        "subject": {"type": ["string", "null"]},
        "question_count": {"type": ["integer", "null"]},
        "total_points": {"type": ["integer", "null"]},
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "no": {"type": "integer"},
                    "form": {"type": "string", "enum": ["choice", "short", "essay"]},
                    "answer": {"type": ["string", "null"]},
                    "answer_source": {"type": "string", "enum": ["answer_sheet", "text", "paper", "none"]},
                    "points": {"type": ["integer", "null"]},
                    "big_unit": {"type": ["string", "null"]},
                    "unit": {"type": ["string", "null"]},
                    "concept": {"type": ["string", "null"]},
                    "qtype": {"type": ["string", "null"]},
                    "difficulty": {"type": ["string", "null"]},
                    "source": {"type": ["string", "null"]},
                },
                "required": ["no", "form", "answer", "answer_source", "points"],
            },
        },
    },
    "required": ["questions"],
}


# ---------------------------------------------------------------- schemas


class Stage(BaseModel):
    key: str
    label: str
    state: str  # pending | running | done | skipped | failed
    detail: Optional[str] = None
    at: Optional[str] = None


class Row(BaseModel):
    no: int
    form: Literal["choice", "short", "essay"] = "choice"
    answer: str = ""
    answer_status: Literal["verified", "unverified"] = "unverified"
    answer_from: Optional[str] = None  # text | template | ai | manual | exam
    points: Optional[int] = None
    area: Optional[str] = None
    big_unit: Optional[str] = None
    unit: Optional[str] = None
    concept: Optional[str] = None
    qtype: Optional[str] = None
    difficulty: Optional[str] = None
    source_note: Optional[str] = None
    public_rate: Optional[int] = None


class Meta(BaseModel):
    title: Optional[str] = None
    subject: Optional[str] = "수학"
    held_on: Optional[date] = None
    kind: Literal["official", "private", "class"] = "private"
    elective: Optional[str] = None
    question_count: Optional[int] = None
    total_points: Optional[int] = None
    grade_cuts: List[Optional[int]] = []
    memo: Optional[str] = None


class ImportFileOut(BaseModel):
    id: int
    purpose: str
    file_name: str
    content_type: str
    size: int


class UsageOut(BaseModel):
    runs: int
    cached: int
    input_tokens: int
    output_tokens: int
    cost_usd: float
    latency_ms: int


class Issue(BaseModel):
    code: str
    message: str
    nos: List[int]


class DraftOut(BaseModel):
    id: int
    scope: str
    student_id: Optional[int]
    student_name: Optional[str]
    status: str
    stages: List[Stage]
    meta: Meta
    questions: List[Row]
    issues: List[Issue]
    notes: List[str]
    error: Optional[str]
    files: List[ImportFileOut]
    source_text: Optional[str]
    exam_id: Optional[int]
    copied_from_exam_id: Optional[int]
    ai_enabled: bool
    model: str
    usage: UsageOut
    created_at: datetime
    updated_at: datetime


class DraftRow(BaseModel):
    id: int
    scope: str
    student_id: Optional[int]
    title: Optional[str]
    status: str
    question_count: int
    updated_at: datetime


# ---------------------------------------------------------------- helpers


def file_response(f) -> Response:
    from urllib.parse import quote

    return Response(content=f.data, media_type=f.content_type,
                    headers={"Content-Disposition": f"inline; filename*=UTF-8''{quote(f.file_name)}"})


def jload(v, default):
    try:
        return json.loads(v) if v else default
    except ValueError:
        return default


def import_model() -> str:
    import os

    return os.getenv(IMPORT_MODEL_ENV) or ai_gemini.model_name()


def fresh_stages() -> List[dict]:
    return [{"key": k, "label": l, "state": "pending", "detail": None, "at": None} for k, l in STAGES]


def set_stage(d: MockImport, key: str, state: str, detail: Optional[str] = None) -> None:
    stages = jload(d.stages, fresh_stages())
    for st in stages:
        if st["key"] == key:
            st["state"] = state
            st["detail"] = detail
            st["at"] = now_utc().isoformat()
    d.stages = json.dumps(stages, ensure_ascii=False)


def get_draft(db: Session, import_id: int) -> MockImport:
    d = db.query(MockImport).options(selectinload(MockImport.files)).filter(MockImport.id == import_id).first()
    if d is None:
        raise HTTPException(status_code=404, detail="가져오기 기록을 찾을 수 없어요.")
    return d


def rows_of(d: MockImport) -> List[dict]:
    return jload(d.questions, [])


def usage_of(db: Session, d: MockImport) -> UsageOut:
    ids = [int(x) for x in (d.ai_run_ids or "").split(",") if x.strip().isdigit()]
    runs = db.query(AiRun).filter(AiRun.id.in_(ids)).all() if ids else []
    return UsageOut(
        runs=sum(1 for r in runs if r.status != "cached"),
        cached=sum(1 for r in runs if r.status == "cached"),
        input_tokens=sum(r.input_tokens for r in runs),
        output_tokens=sum(r.output_tokens + r.thinking_tokens for r in runs),
        cost_usd=round(sum(r.cost_usd for r in runs), 6),
        latency_ms=sum(r.latency_ms or 0 for r in runs),
    )


def draft_out(db: Session, d: MockImport) -> DraftOut:
    meta = Meta(**jload(d.meta, {}))
    rows = [Row(**r) for r in rows_of(d)]
    name = db.query(Student.name).filter(Student.id == d.student_id).scalar() if d.student_id else None
    return DraftOut(
        id=d.id,
        scope=d.scope,
        student_id=d.student_id,
        student_name=name,
        status=d.status,
        stages=[Stage(**s) for s in jload(d.stages, fresh_stages())],
        meta=meta,
        questions=rows,
        issues=[Issue(**i) for i in mock_parse.check_rows([r.model_dump() for r in rows], meta.question_count, meta.total_points)],
        notes=jload(d.notes, []),
        error=d.error,
        files=[ImportFileOut(id=f.id, purpose=f.purpose, file_name=f.file_name, content_type=f.content_type, size=f.size) for f in d.files],
        source_text=d.source_text,
        exam_id=d.exam_id,
        copied_from_exam_id=d.copied_from_exam_id,
        ai_enabled=ai_gemini.enabled(),
        model=import_model(),
        usage=usage_of(db, d),
        created_at=aware(d.created_at),
        updated_at=aware(d.updated_at),
    )


async def read_pdf_or_image(f: UploadFile) -> Tuple[str, bytes]:
    ctype = (f.content_type or "").lower()
    name = (f.filename or "").lower()
    if name.endswith(".pdf"):
        ctype = "application/pdf"
    if ctype != "application/pdf" and not ctype.startswith("image/"):
        raise HTTPException(status_code=415, detail=f"{f.filename}: PDF나 사진만 올릴 수 있어요.")
    data = await f.read()
    if not data:
        raise HTTPException(status_code=422, detail=f"{f.filename}: 빈 파일이에요.")
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=f"{f.filename}: 파일 하나는 20MB까지 올릴 수 있어요.")
    return ctype, data


def put_file(d: MockImport, purpose: str, f: UploadFile, ctype: str, data: bytes) -> None:
    for old in [x for x in d.files if x.purpose == purpose]:
        d.files.remove(old)
    d.files.append(
        MockImportFile(
            purpose=purpose, file_name=(f.filename or "file")[:200], content_type=ctype, size=len(data),
            sha256=hashlib.sha256(data).hexdigest(),
        )
    )
    d.files[-1].data = data


# ---------------------------------------------------------------- merging


def merge_rows(base: List[dict], incoming: List[dict], only: Optional[List[int]] = None) -> List[dict]:
    """Fold new rows in. A teacher-typed or pasted answer/배점 always wins over an AI one."""
    by_no = {r["no"]: dict(r) for r in base}
    for new in incoming:
        no = new["no"]
        if only and no not in only:
            continue
        cur = by_no.get(no)
        if cur is None:
            by_no[no] = new
            continue
        trusted = cur.get("answer_from") in ("text", "template", "manual", "exam")
        for k, v in new.items():
            if k in ("no",):
                continue
            if k in ("answer", "answer_status", "answer_from"):
                if trusted or not new.get("answer"):
                    continue
            if k == "points" and cur.get("points") is not None and (trusted or v is None):
                continue
            if k == "form" and trusted:
                continue
            if v not in (None, "") or k not in cur:
                cur[k] = v
    return [by_no[n] for n in sorted(by_no)]


def validate_ai(raw: dict) -> Tuple[List[dict], dict, List[str]]:
    """Keep only well-formed values. AI answers are suggestions: always 확인 필요."""
    notes = []
    rows = []
    by_no: dict = {}
    for q in raw.get("questions") or []:
        if not isinstance(q, dict):
            continue
        no = mock_parse.norm_int(q.get("no"), 1, 200)
        if no is None:
            continue
        if no in by_no:
            # The same number read twice (시험지 and 정답지): fill in what the first one lacked.
            first = by_no[no]
            for k, v in q.items():
                if v not in (None, "") and first.get(k) in (None, "", "none"):
                    first[k] = v
            if first.get("answer") in (None, "") and q.get("answer") not in (None, ""):
                first["answer"], first["answer_source"] = q.get("answer"), q.get("answer_source")
            continue
        by_no[no] = dict(q)
    for no, q in by_no.items():
        row = mock_parse.blank_row(no)
        form = q.get("form") if q.get("form") in mock_parse.FORMS else None
        ans = mock_parse.norm_answer(q.get("answer"))
        src = q.get("answer_source")
        form = form or (mock_parse.infer_form(ans) if ans else "choice")
        if form == "choice" and ans and ans not in {"1", "2", "3", "4", "5"}:
            notes.append(f"{no}번 객관식 정답 '{ans}'은 버렸어요.")
            ans = ""
        if src in (None, "none") or form == "essay":
            ans = ""
        row["form"] = form
        if ans:
            row["answer"] = ans
            row["answer_status"] = "unverified"
            row["answer_from"] = "ai"
        row["points"] = mock_parse.norm_points(q.get("points"))
        row["big_unit"] = mock_parse.clip(q.get("big_unit"), 60)
        row["unit"] = mock_parse.clip(q.get("unit"), 60)
        row["concept"] = mock_parse.clip(q.get("concept"), 120)
        row["qtype"] = mock_parse.clip(q.get("qtype"), 20)
        row["difficulty"] = mock_parse.norm_difficulty(q.get("difficulty"))
        row["source_note"] = mock_parse.clip(q.get("source"), 120)
        rows.append(row)
    meta = {}
    if isinstance(raw.get("title"), str):
        meta["title"] = mock_parse.clip(raw["title"], 120)
    if isinstance(raw.get("subject"), str):
        meta["subject"] = mock_parse.clip(raw["subject"], 30)
    for k in ("question_count", "total_points"):
        v = mock_parse.norm_int(raw.get(k), 1, 500)
        if v:
            meta[k] = v
    return sorted(rows, key=lambda r: r["no"]), meta, notes


# ---------------------------------------------------------------- the analysis (runs after the response)


def cache_key(files: List[MockImportFile], text: str, only: Optional[List[int]], skip_answers: bool, model: str) -> str:
    raw = json.dumps(
        {
            "files": sorted([f.purpose, f.sha256] for f in files),
            "text": text,
            "only": sorted(only or []),
            "skip_answers": skip_answers,
            "prompt": PROMPT_VERSION,
            "model": model,
        },
        ensure_ascii=False,
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def add_run_id(d: MockImport, run_id: int) -> None:
    ids = [x for x in (d.ai_run_ids or "").split(",") if x]
    ids.append(str(run_id))
    d.ai_run_ids = ",".join(ids[-20:])


def analyze(db: Session, d: MockImport, only: Optional[List[int]] = None, force: bool = False, use_ai: bool = True) -> None:
    """Moves through the stages for real, committing after each so the editor can show progress."""
    meta = jload(d.meta, {})
    rows = rows_of(d)
    notes: List[str] = []
    d.error = None

    set_stage(d, "files", "running")
    db.commit()
    files = list(d.files)
    set_stage(d, "files", "done", f"PDF·사진 {len(files)}개" if files else "파일 없음")
    db.commit()

    # 1) plain parser
    set_stage(d, "parse", "running")
    db.commit()
    text = (d.source_text or "").strip()
    parsed = mock_parse.parse_structured(text) if text and not only else None
    leftover_text = text
    if parsed:
        rows = merge_rows(rows, parsed.rows)
        # kind/subject only hold form defaults until something says otherwise
        meta.update({k: v for k, v in parsed.meta.items() if v and (not meta.get(k) or (parsed.kind == "template" and k in ("kind", "subject")))})
        label = {"template": "AIMON 양식", "json": "JSON", "table": "표", "answer_key": "정답표"}[parsed.kind]
        set_stage(d, "parse", "done", f"{label}에서 {len(parsed.rows)}문항 읽음 (AI 안 씀)")
        if parsed.complete:
            leftover_text = ""
        if parsed.kind == "template" and parsed.complete:
            # The teacher's filled-in 양식 already is the 문항표; files are kept only to look at.
            files = []
            if any(r["answer"] and r["answer_status"] != "verified" for r in parsed.rows):
                notes.append("양식의 정답은 '확인 필요'로 들어갔어요. 정답표와 대조한 뒤 확인해 주세요. (양식에 '정답 확인: 예'로 쓰면 바로 확인됨)")
    else:
        set_stage(d, "parse", "skipped" if not text or only else "done", "정형 데이터 아님" if text and not only else None)
    db.commit()

    need_ai = use_ai and (bool(files) or bool(leftover_text))
    if not need_ai:
        set_stage(d, "cache", "skipped")
        set_stage(d, "ai", "skipped", "필요 없음" if use_ai else "AI 끔")
        finish(db, d, meta, rows, notes)
        return
    if not ai_gemini.enabled():
        set_stage(d, "cache", "skipped")
        set_stage(d, "ai", "failed", "GEMINI_API_KEY가 없어요")
        d.error = "AI를 쓸 수 없어요. 표에서 직접 입력하거나 정답표를 붙여 넣어 주세요."
        finish(db, d, meta, rows, notes, failed=not rows)
        return

    known = {r["no"] for r in rows if r.get("answer") and r.get("answer_from") in ("text", "template", "manual", "exam")}
    skip_answers = bool(rows) and all(r["no"] in known for r in rows) and not only
    model = import_model()
    clipped = leftover_text[:MAX_TEXT]
    key = cache_key(files, clipped, only, skip_answers, model)

    # 2) cache
    set_stage(d, "cache", "running")
    db.commit()
    hit = None
    if not force:
        since = now_utc() - timedelta(days=CACHE_DAYS)
        hit = next(
            (
                r
                for r in db.query(AiRun).filter(AiRun.purpose == "mock_import", AiRun.input_hash == key, AiRun.status == "ok").order_by(AiRun.id.desc()).all()
                if aware(r.created_at) >= since
            ),
            None,
        )
    partial_code = None
    if hit is not None:
        run = AiRun(purpose="mock_import", input_hash=key, prompt_version=PROMPT_VERSION, model=hit.model, status="cached",
                    cached_from_id=hit.id, output_json=hit.output_json)
        db.add(run)
        db.flush()
        add_run_id(d, run.id)
        set_stage(d, "cache", "done", "같은 파일·옵션 결과를 다시 썼어요")
        set_stage(d, "ai", "skipped", "캐시 사용")
        raw = jload(hit.output_json, {})
    else:
        set_stage(d, "cache", "done", "새로 분석해요")
        set_stage(d, "ai", "running", "Gemini에 보내는 중")
        db.commit()
        images = []
        names = []
        for n, f in enumerate(files, 1):
            blob = db.query(MockImportFile.data).filter(MockImportFile.id == f.id).scalar()
            label = ("시험지" if f.purpose == "paper" else "정답지·해설지") + f" ({'PDF' if f.content_type == 'application/pdf' else '사진'})"
            # Only the role and type go with each file; file names can carry a student's name.
            images.append((blob, f.content_type, f"[파일 {n}] {label}"))
            names.append(f"[파일 {n}] {label}")
        payload = {
            "files": names,
            "text": clipped or None,
            "only_numbers": sorted(only) if only else None,
            "skip_answers": skip_answers,
            "expected_question_count": meta.get("question_count"),
            "output_schema": SCHEMA,
        }
        count = len(only) if only else (meta.get("question_count") or max(len(rows), 30))
        # One question is ~80–150 output tokens in Korean JSON; the old 400 + 90/question cut 30-question exams off.
        res = ai_gemini.generate_json(
            INSTRUCTION, payload, SCHEMA, images=images or None, max_output_tokens=min(ai_gemini.MAX_OUTPUT_CAP, 600 + 160 * count),
            model=model, list_key="questions", purpose="mock_import",
        )
        run = AiRun(
            purpose="mock_import",
            input_hash=key,
            prompt_version=PROMPT_VERSION,
            model=res.model,
            # The files themselves are not stored again here; only their roles and hashes.
            input_json=json.dumps({**{k: v for k, v in payload.items() if k != "output_schema"}, "file_hashes": [f.sha256 for f in files]}, ensure_ascii=False)[:20000],
            input_tokens=res.input_tokens,
            output_tokens=res.output_tokens,
            thinking_tokens=res.thinking_tokens,
            cost_usd=ai_gemini.cost_usd(res.input_tokens, res.output_tokens, res.thinking_tokens),
            latency_ms=res.latency_ms,
        )
        warn = [f"응답 진단: {json.dumps(res.diag, ensure_ascii=False)[:1500]}"] if res.diag.get("code") != "ok" or res.attempts > 1 else []
        if res.estimated_usage:
            warn.append("토큰 수는 글자 수로 어림했어요.")
        run.warnings = json.dumps(warn, ensure_ascii=False) if warn else None
        if res.ok:
            run.status = "ok"
            run.output_json = json.dumps(res.data, ensure_ascii=False)
        else:
            # "partial" is never reused from the cache, so the next try asks Gemini again.
            run.status = "partial" if res.partial else "error"
            run.error = f"[{res.code}] {res.error or '실패'}"[:300]
            if res.partial:
                run.output_json = json.dumps(res.data, ensure_ascii=False)
        db.add(run)
        db.flush()
        add_run_id(d, run.id)
        took = f"{res.latency_ms / 1000:.1f}초, 토큰 {res.input_tokens}+{res.output_tokens}" + (f", {res.attempts}번 시도" if res.attempts > 1 else "")
        if not res.ok and not res.partial:
            set_stage(d, "ai", "failed", f"{res.error} ({took})")
            d.error = f"{res.error} 표에서 직접 입력하거나 다시 시도해 주세요."
            finish(db, d, meta, rows, notes, failed=not rows)
            return
        partial_code = None if res.ok else res.code
        set_stage(d, "ai", "done" if res.ok else "failed", took if res.ok else f"{res.error} 읽은 문항만 남겼어요. ({took})")
        raw = res.data or {}

    ai_rows, ai_meta, ai_notes = validate_ai(raw)
    notes += ai_notes
    if only:
        missing = [n for n in only if n not in {r["no"] for r in ai_rows}]
        if missing:
            notes.append(f"{', '.join(map(str, missing))}번은 다시 읽지 못해 그대로 뒀어요.")
    rows = merge_rows(rows, ai_rows, only=only)
    for k, v in ai_meta.items():
        if v and not meta.get(k):
            meta[k] = v
    if not rows:
        set_stage(d, "ai", "failed", "문항을 하나도 찾지 못했어요")
        d.error = "AI가 문항을 하나도 찾지 못했어요. 파일이 시험지가 맞는지 확인하고, 표에서 직접 입력하거나 다시 시도해 주세요."
        logger.warning("mock import %s: AI reply had no usable questions (raw count=%s)", d.id, len(raw.get("questions") or []))
        finish(db, d, meta, rows, notes, failed=True)
        return
    if not ai_rows and not only:
        notes.append("AI가 새로 읽은 문항이 없어 이전 내용을 그대로 뒀어요.")
    expected = meta.get("question_count")
    got = {r["no"] for r in rows}
    missing = [n for n in range(1, (expected or max(got)) + 1) if n not in got]
    if partial_code:
        d.error = (
            f"일부 문항만 추출됐어요: {len(rows)}문항을 읽었고 "
            + (f"{_nos(missing)}번이 빠졌어요. " if missing else "")
            + "빠진 번호를 골라 다시 읽거나 직접 입력해 주세요."
        )
    elif missing and ai_rows:
        notes.append(f"{_nos(missing)}번은 찾지 못했어요. 골라서 다시 읽거나 직접 입력해 주세요.")
    finish(db, d, meta, rows, notes)


def _nos(nums: List[int]) -> str:
    if len(nums) > 12:
        return ", ".join(map(str, nums[:12])) + f" 외 {len(nums) - 12}개"
    return ", ".join(map(str, nums))


def finish(db: Session, d: MockImport, meta: dict, rows: List[dict], notes: List[str], failed: bool = False) -> None:
    set_stage(d, "check", "running")
    if rows and not meta.get("question_count"):
        meta["question_count"] = max(r["no"] for r in rows)
    issues = mock_parse.check_rows(rows, meta.get("question_count"), meta.get("total_points"))
    d.meta = json.dumps(Meta(**meta).model_dump(mode="json"), ensure_ascii=False)
    d.questions = json.dumps(rows, ensure_ascii=False)
    d.notes = json.dumps(notes, ensure_ascii=False)
    set_stage(d, "check", "done", f"문항 {len(rows)}개, 확인할 것 {sum(len(i['nos']) or 1 for i in issues)}개")
    d.status = "failed" if failed else "ready"
    db.commit()


def run_in_background(import_id: int, only: Optional[List[int]], force: bool, use_ai: bool) -> None:
    from . import database
    db = database.SessionLocal()
    try:
        d = get_draft(db, import_id)
        analyze(db, d, only=only, force=force, use_ai=use_ai)
    except Exception as exc:  # never leave a draft stuck in "analyzing"
        logger.exception("mock import %s failed", import_id)
        db.rollback()
        d = db.query(MockImport).filter(MockImport.id == import_id).first()
        if d is not None:
            d.status = "failed"
            d.error = f"분석 중 문제가 생겼어요 ({type(exc).__name__}). 직접 입력하거나 다시 시도해 주세요."
            db.commit()
    finally:
        db.close()


def start(db: Session, d: MockImport, tasks: BackgroundTasks, only=None, force=False, use_ai=True) -> None:
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="이미 분석 중이에요. 잠시만 기다려 주세요.")
    d.status = "analyzing"
    d.error = None
    d.stages = json.dumps(fresh_stages(), ensure_ascii=False)
    db.commit()
    tasks.add_task(run_in_background, d.id, only, force, use_ai)


# ---------------------------------------------------------------- endpoints


@router.post("/admin/mock-imports", response_model=DraftOut, status_code=201)
async def admin_create_import(
    tasks: BackgroundTasks,
    scope: Literal["student", "common"] = Form("student"),
    student_id: Optional[int] = Form(None),
    title: Optional[str] = Form(None),
    text: Optional[str] = Form(None),
    question_count: Optional[int] = Form(None),
    use_ai: bool = Form(True),
    paper: Optional[UploadFile] = File(None),
    answer: Optional[UploadFile] = File(None),
    db: Session = Depends(get_db),
):
    if scope == "student":
        if student_id is None:
            raise HTTPException(status_code=422, detail="어느 학생 시험지인지 골라 주세요.")
        get_student_or_404(db, student_id)
    else:
        student_id = None
    blank = not (text and text.strip()) and paper is None and answer is None
    if blank and not (question_count and 0 < question_count <= 100):
        raise HTTPException(status_code=422, detail="PDF를 올리거나 텍스트를 붙여 넣거나, 문항 수를 적어 주세요.")
    meta = Meta(title=(title or "").strip()[:120] or None, question_count=question_count if question_count and 0 < question_count <= 200 else None)
    d = MockImport(
        scope=scope, student_id=student_id, title=meta.title, status="draft", source_text=(text or "")[:100_000] or None,
        options=json.dumps({"use_ai": use_ai}), meta=json.dumps(meta.model_dump(mode="json"), ensure_ascii=False),
        questions="[]", stages=json.dumps(fresh_stages(), ensure_ascii=False),
    )
    db.add(d)
    for purpose, up in (("paper", paper), ("answer", answer)):
        if up is not None and (up.filename or ""):
            ctype, data = await read_pdf_or_image(up)
            put_file(d, purpose, up, ctype, data)
    if blank:
        # 빈 표: 문항 수만큼 빈 줄을 두고 바로 검토 화면으로 (AI 호출 없음).
        d.questions = json.dumps([mock_parse.blank_row(n) for n in range(1, question_count + 1)], ensure_ascii=False)
        d.status = "ready"
        db.commit()
        return draft_out(db, get_draft(db, d.id))
    db.commit()
    start(db, d, tasks, use_ai=use_ai)
    return draft_out(db, get_draft(db, d.id))


@router.get("/admin/mock-imports", response_model=List[DraftRow])
def admin_imports(student_id: Optional[int] = None, scope: Optional[str] = None, include_done: bool = False, db: Session = Depends(get_db)):
    q = db.query(MockImport)
    if student_id is not None:
        q = q.filter(MockImport.student_id == student_id)
    if scope:
        q = q.filter(MockImport.scope == scope)
    if not include_done:
        q = q.filter(MockImport.status != "done")
    out = []
    for d in q.order_by(MockImport.updated_at.desc()).limit(50).all():
        meta = jload(d.meta, {})
        out.append(DraftRow(id=d.id, scope=d.scope, student_id=d.student_id, title=meta.get("title") or d.title, status=d.status,
                            question_count=len(rows_of(d)), updated_at=aware(d.updated_at)))
    return out


class TemplateOut(BaseModel):
    version: str
    columns: List[str]
    template: str
    prompt: str


@router.get("/admin/mock-imports/template", response_model=TemplateOut)
def import_template():
    """정해진 양식과, ChatGPT 등에 그대로 붙여 넣을 요청문. 채워진 양식은 AI 없이 파서로 읽어요."""
    return TemplateOut(version=mock_parse.TEMPLATE_VERSION, columns=mock_parse.TEMPLATE_COLUMNS,
                       template=mock_parse.TEMPLATE, prompt=mock_parse.TEMPLATE_PROMPT)


@router.get("/admin/mock-imports/{import_id}", response_model=DraftOut)
def admin_import(import_id: int, db: Session = Depends(get_db)):
    return draft_out(db, get_draft(db, import_id))


class SaveIn(BaseModel):
    meta: Meta
    questions: List[Row]


def clean_rows(rows: List[Row]) -> List[dict]:
    out = []
    for r in rows:
        d = r.model_dump()
        d["answer"] = (r.answer or "").strip() if r.form == "essay" else norm_answer(r.answer)
        if not d["answer"]:
            d["answer_status"] = "unverified" if r.form != "essay" else d["answer_status"]
        out.append(d)
    return sorted(out, key=lambda x: x["no"])


@router.put("/admin/mock-imports/{import_id}", response_model=DraftOut)
def admin_save_import(import_id: int, payload: SaveIn, db: Session = Depends(get_db)):
    """임시 저장. Allowed while not registered yet; the table is stored as the teacher left it."""
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="이미 시험지로 등록했어요.")
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="분석이 끝난 뒤에 저장할 수 있어요.")
    d.meta = json.dumps(payload.meta.model_dump(mode="json"), ensure_ascii=False)
    d.title = payload.meta.title
    d.questions = json.dumps(clean_rows(payload.questions), ensure_ascii=False)
    if d.status in ("draft", "failed"):
        d.status = "ready"
    db.commit()
    return draft_out(db, get_draft(db, import_id))


@router.post("/admin/mock-imports/{import_id}/files", response_model=DraftOut)
async def admin_import_file(
    import_id: int,
    purpose: Literal["paper", "answer"] = Form(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    d = get_draft(db, import_id)
    if d.status in ("done", "analyzing"):
        raise HTTPException(status_code=409, detail="지금은 파일을 바꿀 수 없어요.")
    ctype, data = await read_pdf_or_image(file)
    put_file(d, purpose, file, ctype, data)
    db.commit()
    return draft_out(db, get_draft(db, import_id))


@router.get("/admin/mock-imports/{import_id}/files/{file_id}")
def admin_import_file_get(import_id: int, file_id: int, db: Session = Depends(get_db)):
    f = db.query(MockImportFile).filter(MockImportFile.id == file_id, MockImportFile.import_id == import_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    return file_response(f)


class AnalyzeIn(BaseModel):
    nos: List[int] = []  # 선택 문항만 다시 분석
    force: bool = False  # 캐시 무시
    text: Optional[str] = None  # 텍스트를 바꿔서 다시


@router.post("/admin/mock-imports/{import_id}/analyze", response_model=DraftOut)
def admin_analyze_import(import_id: int, payload: AnalyzeIn, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="이미 시험지로 등록했어요.")
    if payload.text is not None:
        d.source_text = payload.text[:100_000] or None
    only = sorted({n for n in payload.nos if 1 <= n <= 200}) or None
    if only and not ai_gemini.enabled():
        raise HTTPException(status_code=409, detail="GEMINI_API_KEY가 없어서 다시 분석할 수 없어요.")
    if only and not d.files and not (d.source_text or "").strip():
        raise HTTPException(status_code=422, detail="다시 읽을 PDF나 텍스트가 없어요.")
    start(db, d, tasks, only=only, force=payload.force)
    return draft_out(db, get_draft(db, import_id))


@router.delete("/admin/mock-imports/{import_id}", status_code=204)
def admin_delete_import(import_id: int, db: Session = Depends(get_db)):
    """Only an unregistered draft can be thrown away; a registered paper is untouched."""
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="등록한 시험지의 기록은 지우지 않아요.")
    db.delete(d)
    db.commit()
    return Response(status_code=204)


class CopyIn(BaseModel):
    scope: Literal["student", "common"] = "student"
    student_id: Optional[int] = None


@router.post("/admin/mock-imports/from-exam/{exam_id}", response_model=DraftOut, status_code=201)
def admin_copy_exam(exam_id: int, payload: CopyIn, db: Session = Depends(get_db)):
    """기존 시험지 복제: the copy opens in the editor and becomes a new paper when registered."""
    exam = get_exam_or_404(db, exam_id)
    if exam.record_only:
        raise HTTPException(status_code=422, detail="성적만 기록한 시험은 복제할 수 없어요.")
    student_id = payload.student_id if payload.scope == "student" else None
    if payload.scope == "student":
        if student_id is None:
            raise HTTPException(status_code=422, detail="어느 학생 시험지인지 골라 주세요.")
        get_student_or_404(db, student_id)
    rows = []
    for q in exam.questions:
        status = getattr(q, "answer_status", None) or "verified"
        known = getattr(q, "points_known", True) is not False and (q.points or 0) > 0
        rows.append(
            {
                **mock_parse.blank_row(q.no),
                "form": q.form if q.form in mock_parse.FORMS else "choice",
                "answer": q.answer or "",
                "answer_status": "verified" if status == "verified" and q.answer else "unverified",
                "answer_from": "exam" if q.answer else None,
                "points": q.points if known else None,
                "area": q.area,
                "big_unit": getattr(q, "big_unit", None),
                "unit": q.unit,
                "concept": getattr(q, "concept", None),
                "qtype": q.qtype,
                "difficulty": getattr(q, "difficulty", None),
                "source_note": getattr(q, "source_note", None),
                "public_rate": q.public_rate,
            }
        )
    meta = Meta(title=f"{exam.title} (복제)"[:120], subject=exam.subject, held_on=exam.held_on, kind=exam.kind if exam.kind in ("official", "private", "class") else "private",
                elective=exam.elective, question_count=len(rows), grade_cuts=parse_cuts(exam.grade_cuts),
                memo=exam.memo)
    d = MockImport(scope=payload.scope, student_id=student_id, title=meta.title, status="ready", meta=json.dumps(meta.model_dump(mode="json"), ensure_ascii=False),
                   questions=json.dumps(rows, ensure_ascii=False), stages=json.dumps(fresh_stages(), ensure_ascii=False), copied_from_exam_id=exam.id)
    db.add(d)
    for f in db.query(MockFile).filter(MockFile.exam_id == exam.id).all():
        blob = db.query(MockFile.data).filter(MockFile.id == f.id).scalar()
        purpose = "paper" if f.purpose == "paper" else "answer"
        d.files.append(MockImportFile(purpose=purpose, file_name=f.file_name, content_type=f.content_type, size=f.size, sha256=hashlib.sha256(blob).hexdigest()))
        d.files[-1].data = blob
    db.commit()
    return draft_out(db, get_draft(db, d.id))


class AssignPart(BaseModel):
    lesson_id: Optional[int] = None
    title: Optional[str] = None
    description: Optional[str] = None
    result_modes: List[Literal["answers", "score", "files"]] = ["answers"]
    note_mode: Literal["required", "optional", "none"] = "none"
    note_scope: Literal["wrong", "picked"] = "wrong"
    note_items: List[int] = []
    result_due_at: datetime
    note_due_at: Optional[datetime] = None


class FinalizeIn(BaseModel):
    meta: Meta
    questions: List[Row]
    assign: Optional[AssignPart] = None  # 등록하면서 바로 과제로 내기 (개인 시험지는 그 학생, 공용은 student_id)
    assign_student_id: Optional[int] = None


class FinalizeOut(BaseModel):
    exam: ExamDetail
    assignment: Optional[AssignmentOut]
    import_id: int


@router.post("/admin/mock-imports/{import_id}/finalize", response_model=FinalizeOut)
def admin_finalize_import(import_id: int, payload: FinalizeIn, db: Session = Depends(get_db)):
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="이미 시험지로 등록했어요.")
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="분석이 끝난 뒤에 등록할 수 있어요.")
    rows = clean_rows(payload.questions)
    if not rows:
        raise HTTPException(status_code=422, detail="문항을 하나 이상 넣어 주세요.")
    nos = [r["no"] for r in rows]
    if len(set(nos)) != len(nos):
        raise HTTPException(status_code=422, detail="같은 번호가 두 번 들어 있어요. 표에서 고쳐 주세요.")
    target = d.student_id if d.scope == "student" else payload.assign_student_id
    if payload.assign is not None and target is None:
        raise HTTPException(status_code=422, detail="과제를 받을 학생을 골라 주세요.")

    # Save what was registered, so the draft shows the final table.
    d.meta = json.dumps(payload.meta.model_dump(mode="json"), ensure_ascii=False)
    d.questions = json.dumps(rows, ensure_ascii=False)
    m = payload.meta
    exam_in = ExamIn(
        title=(m.title or "").strip() or "제목 없는 시험지",
        held_on=m.held_on,
        kind=m.kind,
        subject=(m.subject or "수학").strip() or "수학",
        elective=m.elective,
        grade_cuts=m.grade_cuts,
        memo=m.memo,
        owner_student_id=d.student_id if d.scope == "student" else None,
        source="import",
        questions=[
            QuestionIO(
                no=r["no"], answer=r["answer"], form=r["form"], points=r["points"], area=r["area"], unit=r["unit"],
                qtype=r["qtype"], public_rate=r["public_rate"],
                answer_status="verified" if r["answer_status"] == "verified" and (r["answer"] or r["form"] == "essay") else "unverified",
                big_unit=r["big_unit"], concept=r["concept"], difficulty=r["difficulty"], source_note=r["source_note"],
            )
            for r in rows
        ],
    )
    # One transaction: the 시험지, its files and "done" are saved together or not at all,
    # so a failed try never leaves a half-made 시험지 behind (and a retry cannot make two).
    try:
        exam_id = build_exam(exam_in, db).id
        for f in d.files:
            blob = db.query(MockImportFile.data).filter(MockImportFile.id == f.id).scalar()
            db.add(MockFile(exam_id=exam_id, purpose="paper" if f.purpose == "paper" else "solution", file_name=f.file_name,
                            content_type=f.content_type, size=f.size, data=blob))
        d.exam_id = exam_id
        d.status = "done"
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        logger.exception("mock import %s finalize failed", import_id)
        raise HTTPException(status_code=500, detail=f"시험지를 저장하다 문제가 생겼어요 ({type(exc).__name__}). 아무것도 저장하지 않았어요. 다시 해 주세요.")

    assignment = None
    if payload.assign is not None:
        a = payload.assign
        assignment = admin_assign_mock(
            MockAssignIn(student_id=target, exam_id=exam_id, lesson_id=a.lesson_id, title=a.title, description=a.description,
                         result_modes=a.result_modes, note_mode=a.note_mode, note_scope=a.note_scope, note_items=a.note_items,
                         result_due_at=a.result_due_at, note_due_at=a.note_due_at),
            db,
        )
    return FinalizeOut(exam=exam_detail(db, get_exam_or_404(db, exam_id)), assignment=assignment, import_id=d.id)


# ---------------------------------------------------------------- 성적만 기록


class RecordIn(BaseModel):
    title: str = ""  # 비우면 "모의고사 기록"
    held_on: Optional[date] = None  # 비우면 오늘
    question_count: Optional[int] = None
    score: Optional[int] = None
    grade: Optional[int] = None
    percentile: Optional[int] = None
    wrong_nos: List[int] = []
    memo: Optional[str] = None


@router.post("/admin/students/{student_id}/mock-records", status_code=201)
def admin_record_score(student_id: int, payload: RecordIn, db: Session = Depends(get_db)):
    """시험지 없이 시험명·응시일·점수·등급·오답 번호만 남긴다. 바로 확정된 성적이 되고, 공개는 따로."""
    from .v2_mock import admin_detail

    get_student_or_404(db, student_id)
    title = (payload.title or "").strip() or "모의고사 기록"
    held_on = payload.held_on or datetime.now(KST).date()
    if payload.score is not None and not 0 <= payload.score <= 200:
        raise HTTPException(status_code=422, detail="점수를 확인해 주세요.")
    if payload.grade is not None and not 1 <= payload.grade <= 9:
        raise HTTPException(status_code=422, detail="등급은 1부터 9까지예요.")
    if payload.percentile is not None and not 0 <= payload.percentile <= 100:
        raise HTTPException(status_code=422, detail="백분위는 0부터 100까지예요.")
    wrong = sorted({n for n in payload.wrong_nos if n > 0})
    count = payload.question_count or (wrong[-1] if wrong else None)  # 문항 수를 비우면 가장 큰 오답 번호까지
    if count is not None and not 1 <= count <= 100:
        raise HTTPException(status_code=422, detail="문항 수는 1부터 100까지예요.")
    if wrong and (wrong[0] < 1 or wrong[-1] > count):
        raise HTTPException(status_code=422, detail=f"오답 번호는 1번부터 {count}번 사이예요.")
    if db.query(MockExam).filter(MockExam.owner_student_id == student_id, MockExam.record_only.is_(True), MockExam.title == title,
                                 MockExam.held_on == held_on).first():
        raise HTTPException(status_code=409, detail="같은 날 같은 이름으로 이미 기록했어요.")

    from .models_mock import MockQuestion

    exam = MockExam(title=title[:120], held_on=held_on, kind="private", subject="수학", owner_student_id=student_id,
                    source="record", record_only=True, memo=(payload.memo or "").strip()[:300] or None)
    for no in range(1, (count or 0) + 1):
        exam.questions.append(MockQuestion(no=no, answer="", answer_status="unverified", form="choice", points=0, points_known=False))
    db.add(exam)
    db.flush()
    taken = datetime.combine(held_on, time(12, 0), tzinfo=KST)
    now = now_utc()
    attempt = MockAttempt(
        exam_id=exam.id, student_id=student_id, assignment_id=None,
        reported_score=payload.score, reported_grade=payload.grade, percentile=payload.percentile,
        recorded_wrong=",".join(map(str, wrong)) if count else None,
        status="confirmed", result_submitted_at=taken, final_score=payload.score, final_grade=payload.grade,
        confirmed_at=now, confirmed_by="림쌤 (성적만 기록)",
    )
    db.add(attempt)
    db.commit()
    return admin_detail(db, attempt.id)
