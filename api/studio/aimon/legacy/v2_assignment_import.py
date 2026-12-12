"""AIMON 2.0 — 과제 AI 일괄 등록 (사진·텍스트 → 검토 → 한 번에 등록).

Same shape as 시험지 가져오기 (v2_mock_import): a draft, real stages, AiRun logging and caching.
- Checklists, bullets, numbered lists and 카톡 공지 lists are read by ``assign_parse`` with no AI.
- Photos and free text go to Gemini (flash-lite) with a JSON schema. It only copies what is
  written: no invented 교재, pages, dates or priorities. Due words are turned into dates here.
- Every row is matched against this student's own 교재, FIX/PATCH numbers and the registered
  모의고사. Nothing new (교재, 시험지) is ever created from AI output.
- Analysis never creates homework. 등록 creates every selected row in one transaction, and the
  draft remembers what it created, so a retry cannot make doubles.
No student name, phone or school is sent to Gemini.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from datetime import date, datetime, timedelta
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Response, UploadFile
from pydantic import BaseModel
from ..orm import Session, selectinload

from . import ai_gemini
from . import assign_parse as P
from .database import get_db
from .models_assign_import import AssignmentImport, AssignmentImportFile
from .models_calendar import AssignmentMaterial
from .models_mock import MockAttempt, MockExam, MockTask
from .models_plus import AiRun, FixPatch
from .models_textbook import StudentTextbook, Textbook
from .models_v2 import Assignment
from .textbook_common import TextbookRange, attach_textbook, check_range
from .v2 import KST, MAX_FILE_BYTES, AssignmentOut, assignment_out, aware, get_assignment_or_404, get_student_or_404, now_utc, to_utc

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v2", tags=["v2-assignment-import"])

PROMPT_VERSION = "assign-2"
CACHE_DAYS = 30
MAX_TEXT = 12_000
MAX_IMAGES = 6  # photos sent to AI
MAX_FILES = 10

STAGES = [("files", "파일 확인"), ("parse", "글 읽기"), ("cache", "이전 분석 찾기"), ("ai", "AI 분석"), ("match", "교재·시험지 맞추기")]

INSTRUCTION = (
    "너는 교사가 쓴 숙제 문장을 검토용 과제 목록으로 옮기는 도구다. 서로 독립적으로 할 수 있는 숙제는 한 문장 안에 있어도 반드시 각각 별도 항목으로 나눠라. "
    "모의고사 회차 범위(예: 7~10회)나 열거(예: 7회, 8회, 9회, 10회)는 회차별 과제 하나씩 출력해라. 회차·범위·문항 수를 합치거나 바꾸지 마라. "
    "원문에 있는 것만 옮기고 추측하거나 새 과제를 만들지 마라: 교재명, 쪽, 문항 번호, 마감, 우선순위가 없으면 null. "
    "모의고사, FIX, PATCH라고 명확히 적힌 경우에만 해당 kind를 쓰고, 종류가 불분명하면 basic으로 제안해라. FIX/PATCH면 title에도 원문의 표기를 포함해라. 모의고사 오답·복습은 basic이다. "
    "등록된 모의고사/교재 이름이 제공된 경우 그 이름을 보존해 매칭할 수 있게 해라. 어떤 등록 정보가 있는지 모르면 새 이름을 만들지 마라. "
    "due_text는 실제 날짜나 기한 표현만 원문 그대로 옮겨라 (예: '금요일까지', '11/29 밤 10시'). '10회까지', '30번까지'처럼 회차·문항 범위의 끝을 나타내는 말은 마감일이 아니다. 마감이 명시되지 않으면 null. 날짜를 계산하지 마라. "
    "priority는 '중요', '필수', '★' 같은 표시가 있으면 high, '선택' 같은 표시면 low, 없으면 null. "
    "사람 이름, 전화번호, 학교 등 개인정보는 어떤 필드에도 쓰지 마라. 인사말은 과제가 아니다. "
    "output_schema 형식의 JSON 하나만 출력한다."
)

SCHEMA = {
    "type": "object",
    "properties": {
        "tasks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "kind": {"type": "string", "enum": ["basic", "FIX", "PATCH", "mock"]},
                    "textbook_name": {"type": ["string", "null"]},
                    "unit": {"type": ["string", "null"]},
                    "page_from": {"type": ["integer", "null"]},
                    "page_to": {"type": ["integer", "null"]},
                    "problems": {"type": ["string", "null"]},
                    "instructions": {"type": ["string", "null"]},
                    "priority": {"type": ["string", "null"], "enum": ["high", "low", None]},
                    "due_text": {"type": ["string", "null"]},
                    "fix_no": {"type": ["integer", "null"]},
                    "mock_name": {"type": ["string", "null"]},
                },
                "required": ["title", "kind"],
            },
        }
    },
    "required": ["tasks"],
}


# ---------------------------------------------------------------- schemas


class Row(BaseModel):
    key: str
    include: bool = True
    kind: Literal["basic", "FIX", "PATCH", "mock"] = "basic"
    title: str = ""
    textbook_name: Optional[str] = None
    textbook_id: Optional[int] = None
    textbook_match: Optional[str] = None  # exact | fuzzy | manual
    unit: Optional[str] = None
    page_from: Optional[int] = None
    page_to: Optional[int] = None
    problems: Optional[str] = None
    instructions: Optional[str] = None
    priority: Optional[Literal["high", "low"]] = None
    due_at: Optional[datetime] = None
    due_text: Optional[str] = None
    fix_no: Optional[int] = None
    fix_existing_id: Optional[int] = None
    mock_name: Optional[str] = None
    mock_exam_id: Optional[int] = None
    duplicate_of: Optional[dict] = None
    warnings: List[str] = []
    source: str = "text"
    touched: bool = False  # the teacher edited it; matching no longer flips include
    files: List[int] = []  # import file ids handed out with this homework
    related: Optional[dict] = None  # {id, title, due_at}: the earlier homework a "틀린 문제 다시" line points at
    line: Optional[str] = None  # the words it came from


class Stage(BaseModel):
    key: str
    label: str
    state: str
    detail: Optional[str] = None
    at: Optional[str] = None


class Choice(BaseModel):
    id: int
    label: str
    role: Optional[str] = None


class DraftOut(BaseModel):
    id: int
    student_id: int
    status: str
    stages: List[Stage]
    items: List[Row]
    notes: List[str]
    error: Optional[str]
    files: List[dict]
    source_text: Optional[str]
    created_ids: List[int]
    ai_enabled: bool
    usage: dict
    textbooks: List[Choice]  # this student's 교재 (주교재 first)
    exams: List[Choice]  # 모의고사 the student can be given
    fix_next: dict
    next_lesson_at: Optional[datetime] = None


# ---------------------------------------------------------------- helpers


def jload(v, default):
    try:
        return json.loads(v) if v else default
    except ValueError:
        return default


def fresh_stages() -> List[dict]:
    return [{"key": k, "label": l, "state": "pending", "detail": None, "at": None} for k, l in STAGES]


def set_stage(d: AssignmentImport, key: str, state: str, detail: Optional[str] = None) -> None:
    st = jload(d.stages, fresh_stages())
    for s in st:
        if s["key"] == key:
            s.update(state=state, detail=detail, at=now_utc().isoformat())
    d.stages = json.dumps(st, ensure_ascii=False)


def get_draft(db: Session, import_id: int) -> AssignmentImport:
    d = db.query(AssignmentImport).options(selectinload(AssignmentImport.files)).filter(AssignmentImport.id == import_id).first()
    if d is None:
        raise HTTPException(status_code=404, detail="가져오기 기록을 찾을 수 없어요.")
    return d


def student_books(db: Session, student_id: int) -> List[dict]:
    rows = (
        db.query(StudentTextbook, Textbook)
        .join(Textbook, Textbook.id == StudentTextbook.textbook_id)
        .filter(StudentTextbook.student_id == student_id)
        .order_by(StudentTextbook.is_active.desc(), StudentTextbook.role, StudentTextbook.position)
        .all()
    )
    return [{"id": t.id, "title": t.title, "short_title": t.short_title, "role": st.role, "active": st.is_active} for st, t in rows]


def student_exams(db: Session, student_id: int) -> List[dict]:
    taken = {x[0] for x in db.query(MockAttempt.exam_id).filter(MockAttempt.student_id == student_id).all()}
    out = []
    for e in db.query(MockExam).order_by(MockExam.held_on.desc().nullslast(), MockExam.id.desc()).all():
        owner = getattr(e, "owner_student_id", None)
        if getattr(e, "record_only", False) or (owner is not None and owner != student_id):
            continue
        out.append({"id": e.id, "title": e.title, "taken": e.id in taken})
    return out


def usage(db: Session, d: AssignmentImport) -> dict:
    ids = [int(x) for x in (d.ai_run_ids or "").split(",") if x.strip().isdigit()]
    runs = db.query(AiRun).filter(AiRun.id.in_(ids)).all() if ids else []
    return {
        "runs": sum(1 for r in runs if r.status != "cached"),
        "cached": sum(1 for r in runs if r.status == "cached"),
        "input_tokens": sum(r.input_tokens for r in runs),
        "output_tokens": sum(r.output_tokens + r.thinking_tokens for r in runs),
        "cost_usd": round(sum(r.cost_usd for r in runs), 6),
        "latency_ms": sum(r.latency_ms or 0 for r in runs),
    }


def draft_out(db: Session, d: AssignmentImport) -> DraftOut:
    from .v2_fixpatch import next_numbers

    books = student_books(db, d.student_id)
    return DraftOut(
        id=d.id,
        student_id=d.student_id,
        status=d.status,
        stages=[Stage(**s) for s in jload(d.stages, fresh_stages())],
        items=[Row(**r) for r in jload(d.items, [])],
        notes=jload(d.notes, []),
        error=d.error,
        files=[{"id": f.id, "file_name": f.file_name, "content_type": f.content_type, "size": f.size} for f in d.files],
        source_text=d.source_text,
        created_ids=jload(d.created_ids, []),
        ai_enabled=ai_gemini.enabled(),
        usage=usage(db, d),
        textbooks=[Choice(id=b["id"], label=b["title"] + ("" if b["active"] else " (끝냄)"), role=b["role"]) for b in books],
        exams=[Choice(id=e["id"], label=e["title"] + (" (이미 받음)" if e["taken"] else "")) for e in student_exams(db, d.student_id)],
        fix_next=next_numbers(db, d.student_id),
        next_lesson_at=next_lesson_at(db, d.student_id),
    )


def next_lesson_at(db: Session, student_id: int) -> Optional[datetime]:
    """Start of the student's next lesson on the calendar (1.0 rules + events + 2.0 lessons)."""
    try:
        from .v2_calendar import at_kst, expand, live

        now = datetime.now(KST)
        for o in expand(db, now.date(), now.date() + timedelta(days=60), [student_id]):
            if live(o):
                at = at_kst(o.date, o.start)
                if at > now:
                    return at
    except Exception:  # calendar tables missing (old DB) or bad rows: just no "다음 수업"
        logger.warning("next lesson lookup failed for student %s", student_id, exc_info=True)
    return None


def student_names(db: Session, student_id: int) -> List[str]:
    from .models import Student

    st = db.query(Student).filter(Student.id == student_id).first()
    if st is None or not st.name:
        return []
    name = st.name.strip()
    return [name] + ([name[1:]] if len(name) == 3 else [])


def find_related(db: Session, student_id: int, row: dict, books: List[dict]) -> Optional[dict]:
    """For "일품 틀린 문제 다시 풀기": the latest earlier homework on the same 교재 (or a similar title)."""
    since = now_utc() - timedelta(days=45)
    cands = [a for a in db.query(Assignment).filter(Assignment.student_id == student_id).order_by(Assignment.id.desc()).limit(80).all()
             if aware(a.created_at) >= since]
    text = row.get("line") or row.get("title") or ""
    b, sc = P.best_textbook(text, books) if books else (None, 0)
    for a in cands:
        ref = a.textbook_ref
        if (b and sc >= 0.78 and ref and ref.textbook_id == b["id"]) or (b and sc >= 0.78 and P.norm(b.get("short_title") or b["title"]) in P.norm(a.title)):
            return {"id": a.id, "title": a.title, "due_at": a.due_at.isoformat() if a.due_at else None}
    words = [w for w in re.split(r"\s+", P.PAST_REF.sub(" ", text)) if len(w) >= 2 and w not in P.STOP]
    for a in cands:
        if words and any(w in a.title for w in words[:2]):
            return {"id": a.id, "title": a.title, "due_at": a.due_at.isoformat() if a.due_at else None}
    return None


def to_row(x: P.Draft, key: str, source: str, today: date, next_lesson: Optional[datetime] = None) -> dict:
    due, word = P.resolve_due_ctx(x.due_text or "", today, next_lesson)
    return Row(
        key=key, kind=x.kind if x.kind in P.KINDS else "basic", title=(x.title or "")[:150], textbook_name=x.textbook_name,
        page_from=x.page_from, page_to=x.page_to, problems=x.problems, instructions=(x.instructions or None) and x.instructions[:280],
        priority=x.priority if x.priority in ("high", "low") else None, due_at=due, due_text=word or (x.due_text if x.due_text and not due else None),
        fix_no=x.fix_no, mock_name=x.mock_name, source=source, unit=x.extra.get("unit"), line=(x.raw or None) and x.raw[:200],
    ).model_dump(mode="json")


def annotate(db: Session, student_id: int, rows: List[dict]) -> List[dict]:
    """Match each row to this student's 교재, FIX/PATCH and 모의고사, and flag doubles/missing parts."""
    from .v2_fixpatch import next_numbers

    books = student_books(db, student_id)
    exams = student_exams(db, student_id)
    fix_next = next_numbers(db, student_id)
    open_rows = [a for a in db.query(Assignment).filter(Assignment.student_id == student_id).all() if a.status != "done" and getattr(a, "cancelled_at", None) is None]
    out = []
    for r in rows:
        w: List[str] = []
        r = dict(r)
        # 교재
        if not r.get("textbook_id") or r.get("textbook_match") != "manual":
            text = " ".join(filter(None, [r.get("textbook_name"), r.get("title")]))
            b, sc = P.best_textbook(text, [x for x in books]) if books else (None, 0)
            if b and sc >= 0.78:
                r["textbook_id"] = b["id"]
                r["textbook_match"] = "exact" if sc >= 1 else "fuzzy"
                if sc < 1:
                    w.append(f"교재를 '{b['title']}'로 짐작했어요. 맞는지 봐 주세요.")
            else:
                r["textbook_id"] = None if r.get("textbook_match") != "manual" else r.get("textbook_id")
                r["textbook_match"] = None if r.get("textbook_match") != "manual" else "manual"
                if r.get("textbook_name") or r.get("page_from"):
                    w.append("이 학생 교재에서 찾지 못했어요. 교재를 고르거나 비워 두세요.")
        if r.get("page_from") and r.get("page_to") and r["page_to"] < r["page_from"]:
            r["page_from"], r["page_to"] = r["page_to"], r["page_from"]
        # FIX / PATCH
        r["fix_existing_id"] = None
        if r.get("kind") in ("FIX", "PATCH") and r.get("fix_no"):
            fp = db.query(FixPatch).filter(FixPatch.student_id == student_id, FixPatch.series == r["kind"], FixPatch.no == r["fix_no"]).first()
            if fp is not None:
                ex = db.query(Assignment).filter(Assignment.id == fp.assignment_id).first()
                if ex is not None:
                    r["fix_existing_id"] = ex.id
                    w.append(f"이미 있는 {r['kind']} {r['fix_no']:02d}이에요. 등록하면 새 번호로 하나 더 생겨요.")
        # 모의고사
        if r.get("kind") == "basic" and not P.MOCK_REVIEW.search(r.get("title") or ""):
            normalized_title = P.norm(r.get("title") or "")
            exact_exams = [e for e in exams if P.norm(e.get("title") or "") and P.norm(e["title"]) in normalized_title]
            if len(exact_exams) == 1:
                r["kind"] = "mock"
                r["mock_name"] = r.get("mock_name") or r.get("title")
                r["mock_exam_id"] = exact_exams[0]["id"]
        if r.get("kind") == "mock":
            if not r.get("mock_exam_id"):
                e, sc = P.best_exam(r.get("mock_name") or r.get("title") or "", exams) if exams else (None, 0)
                if e and sc >= 0.6:
                    r["mock_exam_id"] = e["id"]
            exam = next((e for e in exams if e["id"] == r.get("mock_exam_id")), None)
            if exam is None:
                r["mock_exam_id"] = None
                w.append("시험지를 아직 연결하지 않았어요. 모의고사 과제를 먼저 내고 나중에 연결할 수 있어요.")
            elif exam["taken"]:
                w.append("이 학생이 이미 받은 모의고사예요. 다시 낼 수 없어요.")
        # 중복
        r["duplicate_of"] = None
        for a in open_rows:
            bare = re.sub(r"^(FIX|PATCH)\s*\d{1,3}\s*", "", a.title or "", flags=re.I)
            mine = re.sub(r"^(FIX|PATCH|픽스|패치)\s*#?\s*\d{0,3}\s*", "", r.get("title") or "", flags=re.I)
            same_title = P.similar(a.title, r.get("title") or "") >= 0.86 or (bool(mine) and P.similar(bare, mine) >= 0.9)
            ref = a.textbook_ref
            same_range = bool(ref and r.get("textbook_id") == ref.textbook_id and r.get("page_from") and ref.page_from == r.get("page_from") and ref.page_to == r.get("page_to"))
            if same_title or same_range:
                r["duplicate_of"] = {"id": a.id, "title": a.title}
                w.append(f"아직 안 끝난 같은 과제가 있어요: {a.title}")
                break
        # 필수
        if not (r.get("title") or "").strip():
            w.append("과제 이름이 비어 있어요.")
        if r.get("kind") in ("FIX", "PATCH") and r.get("fix_no") and not r.get("fix_existing_id"):
            nxt = fix_next.get(r["kind"])
            if nxt and r["fix_no"] != nxt:
                w.append(f"등록하면 {r['kind']} {nxt:02d}로 번호가 붙어요 (글·파일에는 {r['fix_no']:02d}).")
        if not r.get("due_at"):
            if r.get("due_text") == "다음 수업 전":
                w.append("캘린더에 다음 수업이 없어요. 마감을 직접 넣어 주세요.")
            else:
                w.append("마감이 없어요. 공통 마감을 쓰거나 직접 넣어 주세요." if not r.get("due_text") else f"마감 '{r['due_text']}'을 날짜로 못 바꿨어요.")
        if not r.get("touched"):
            blocked = r.get("duplicate_of") or (r.get("kind") == "mock" and any("이미 받은" in x for x in w))
            r["include"] = not blocked
        r["warnings"] = w
        out.append(Row(**r).model_dump(mode="json"))
    return out


# ---------------------------------------------------------------- analysis


def cache_key(files: List[AssignmentImportFile], text: str, model: str) -> str:
    raw = json.dumps({"files": sorted(f.sha256 for f in files), "text": text, "prompt": PROMPT_VERSION, "model": model}, ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def add_run(d: AssignmentImport, run_id: int) -> None:
    ids = [x for x in (d.ai_run_ids or "").split(",") if x] + [str(run_id)]
    d.ai_run_ids = ",".join(ids[-20:])


def is_pdf(f: AssignmentImportFile) -> bool:
    return f.content_type == "application/pdf"


def ai_rows_from(raw: dict, start_no: int, today: date, next_lesson: Optional[datetime]) -> List[dict]:
    out = []
    for i, t in enumerate(raw.get("tasks") or []):
        if not isinstance(t, dict) or not str(t.get("title") or "").strip():
            continue
        kind = t.get("kind") if t.get("kind") in P.KINDS else "basic"
        mock_evidence = " ".join(str(t.get(k) or "") for k in ("title", "mock_name"))
        if kind == "mock" and (P.MOCK_REVIEW.search(str(t.get("title") or "")) or not P.MOCK.search(mock_evidence)):
            kind = "basic"  # Only explicit exam evidence permits the mock kind.
        original_title = str(t["title"]).strip()
        fix_marker = P.FIXPATCH.search(original_title)
        if kind in ("FIX", "PATCH") and (not fix_marker or ("FIX" if fix_marker.group(1).upper() in ("FIX", "픽스") else "PATCH") != kind):
            kind = "basic"  # Do not infer a special series from the AI label alone.
        expansion_source = original_title
        if kind == "mock" and not P.MOCK.search(expansion_source) and t.get("mock_name"):
            expansion_source = f"{t['mock_name']} {original_title}"
        expanded_titles = P.expand_mock_rounds(expansion_source) if kind == "mock" else [original_title]
        for round_index, expanded_title in enumerate(expanded_titles):
            x = P.Draft(
                title=P.tidy_title(expanded_title)[:150] or expanded_title[:150],
                kind=kind,
                textbook_name=(str(t["textbook_name"])[:80] if t.get("textbook_name") else None),
                page_from=t.get("page_from") if isinstance(t.get("page_from"), int) and 0 < t["page_from"] < 5000 else None,
                page_to=t.get("page_to") if isinstance(t.get("page_to"), int) and 0 < t["page_to"] < 5000 else None,
                problems=(str(t["problems"])[:120] if t.get("problems") else None),
                instructions=(str(t["instructions"])[:280] if t.get("instructions") else None),
                priority=t.get("priority") if t.get("priority") in ("high", "low") else None,
                due_text=(str(t["due_text"])[:60] if t.get("due_text") and P.has_due_words(str(t["due_text"])) else None),
                fix_no=t.get("fix_no") if isinstance(t.get("fix_no"), int) and 0 < t["fix_no"] < 1000 else None,
                mock_name=(expanded_title[:120] if kind == "mock" else (str(t["mock_name"])[:120] if t.get("mock_name") else None)),
                extra={"unit": (str(t["unit"])[:80] if t.get("unit") else None)},
            )
            if x.page_from and not x.page_to:
                x.page_to = x.page_from
            out.append(to_row(x, f"a{start_no + i + 1}_{round_index + 1}", "ai", today, next_lesson))
    return out


def link_files(rows: List[dict], files: List[AssignmentImportFile], today: date) -> List[dict]:
    """PDFs (and photos named like FIX_07): join the line that mentions them, or become their own homework."""
    extra: List[dict] = []
    for n, f in enumerate(files, 1):
        fd, generic = P.parse_filename(f.file_name)
        target = None
        if fd.kind in ("FIX", "PATCH"):
            target = next((r for r in rows if r["kind"] == fd.kind and fd.fix_no and r.get("fix_no") == fd.fix_no), None)
        if target is None:
            target = next((r for r in rows if r.get("_attach_ref") and not r["files"]), None)
        if target is None:
            # "5회 모의고사 풀기" + 윤지_기말고사_대비_5회_문제지.pdf: same 회차, and the 모의고사 to sit wins over its 오답
            rounds = set(re.findall(r"(\d{1,2})\s*회", re.sub(r"[_\-]+", " ", f.file_name)))
            if rounds:
                same = [r for r in rows if not r["files"] and rounds & set(re.findall(r"(\d{1,2})\s*회", r.get("title") or ""))]
                target = next((r for r in same if r["kind"] == "mock"), None) or (same[0] if len(same) == 1 else None)
        if target is None and not generic:
            target = next((r for r in rows if r["source"] != "file" and P.similar(r["title"], fd.title) >= 0.8), None)
        if target is not None:
            target["files"].append(f.id)
            if target["kind"] == "basic" and fd.kind in ("FIX", "PATCH"):
                target["kind"], target["fix_no"] = fd.kind, fd.fix_no
            topic = fd.extra.get("topic")
            if target["kind"] in ("FIX", "PATCH") and topic and P.norm(topic) not in P.norm(target["title"]):
                rest = re.sub(r"^(FIX|PATCH|픽스|패치)\s*#?\s*\d{0,3}\s*", "", target["title"], flags=re.I).strip()
                target["title"] = f"{topic} {rest}".strip()[:150]
            continue
        row = to_row(fd, f"f{n}", "file", today)
        row["files"] = [f.id]
        row["line"] = f.file_name[:200]
        if fd.kind in ("FIX", "PATCH"):
            row["title"] = fd.extra.get("topic") or f"{fd.kind} 전체"
        if generic:
            row["_generic"] = True
        extra.append(row)
    return rows + extra


def analyze(db: Session, d: AssignmentImport, force: bool = False, use_ai: bool = True) -> None:
    """Parser first, line by line; only photos, prose and lines the parser cannot split go to Gemini."""
    today = datetime.now(KST).date()
    notes: List[str] = []
    d.error = None
    files = list(d.files)
    by_name = [f for f in files if is_pdf(f) or P.FIXPATCH.match(re.sub(r"[_\-]+", " ", f.file_name))]
    photos = [f for f in files if f not in by_name]
    set_stage(d, "files", "done", (f"PDF {len(by_name)}개는 파일 이름으로, " if by_name else "") + (f"사진 {len(photos)}장은 AI로" if photos else "") if files else "파일 없음")
    db.commit()

    if len(photos) > MAX_IMAGES:
        notes.append(f"사진은 앞의 {MAX_IMAGES}장만 AI로 읽었어요.")
    nl = next_lesson_at(db, d.student_id)
    set_stage(d, "parse", "running")
    db.commit()
    text = (d.source_text or "").strip()
    rows: List[dict] = []
    ai_text = ""
    # Expand explicit multi-round mock homework before either the plain or AI parser.
    # The saved source_text remains untouched; only the analysis view is expanded.
    text = "\n".join(part for line in text.splitlines() for part in P.expand_mock_rounds(line))
    common_due = None
    ambiguous: List[str] = []
    slot = None  # where AI rows for ambiguous lines go
    listed = P.parse_list(text) if text else None
    lines = None if listed or not text else P.read_lines(text, student_names(db, d.student_id))
    if listed:
        rows = [to_row(x, f"t{i + 1}", "text", today, nl) for i, x in enumerate(listed)]
        for r, x in zip(rows, listed):
            r["_attach_ref"] = x.extra.get("attach_ref")
        set_stage(d, "parse", "done", f"목록에서 {len(rows)}개 읽음 (AI 안 씀)")
    elif lines:
        common_due = lines.common_due
        ambiguous = lines.ambiguous
        for kind, i in lines.order:
            if kind == "p":
                x = lines.drafts[i]
                r = to_row(x, f"t{len(rows) + 1}", "text", today, nl)
                r["_attach_ref"] = x.extra.get("attach_ref")
                r["_past_ref"] = x.extra.get("past_ref")
                rows.append(r)
            elif slot is None:
                slot = len(rows)
        ai_text = "\n".join(ambiguous)
        bits = [f"{len(lines.drafts)}개는 바로 읽음"] if lines.drafts else []
        if ambiguous:
            bits.append(f"{len(ambiguous)}줄은 AI로")
        if common_due:
            bits.append(f"마감 '{common_due}'")
        set_stage(d, "parse", "done", ", ".join(bits) or "읽을 과제 없음")
    else:
        ai_text = text
        set_stage(d, "parse", "skipped" if not text else "done", "자유 글이라 AI로 읽어요" if text else None)
    db.commit()

    need_ai = use_ai and (bool(photos) or bool(ai_text))
    ai_ok = not need_ai
    if need_ai and not ai_gemini.enabled():
        set_stage(d, "cache", "skipped")
        set_stage(d, "ai", "failed", "GEMINI_API_KEY가 없어요")
        d.error = "AI를 쓸 수 없어요. 읽은 것만 넣었어요. 나머지는 직접 넣어 주세요."
        need_ai = False
    elif not need_ai:
        set_stage(d, "cache", "skipped")
        set_stage(d, "ai", "skipped", "필요 없음" if use_ai else "AI 끔")

    ai_rows: List[dict] = []
    if need_ai:
        model = os.getenv("GEMINI_ASSIGN_MODEL") or ai_gemini.model_name()
        clipped = ai_text[:MAX_TEXT]
        key = cache_key(photos, clipped, model)
        set_stage(d, "cache", "running")
        db.commit()
        hit = None
        if not force:
            since = now_utc() - timedelta(days=CACHE_DAYS)
            hit = next((r for r in db.query(AiRun).filter(AiRun.purpose == "assign_import", AiRun.input_hash == key, AiRun.status == "ok").order_by(AiRun.id.desc()).all()
                        if aware(r.created_at) >= since), None)
        raw = None
        if hit is not None:
            run = AiRun(purpose="assign_import", input_hash=key, prompt_version=PROMPT_VERSION, model=hit.model, status="cached", cached_from_id=hit.id, output_json=hit.output_json)
            db.add(run)
            db.flush()
            add_run(d, run.id)
            set_stage(d, "cache", "done", "같은 입력의 결과를 다시 썼어요")
            set_stage(d, "ai", "skipped", "캐시 사용")
            raw = jload(hit.output_json, {})
        else:
            set_stage(d, "cache", "done", "새로 분석해요")
            set_stage(d, "ai", "running", "Gemini에 보내는 중")
            db.commit()
            images = [(db.query(AssignmentImportFile.data).filter(AssignmentImportFile.id == f.id).scalar(), f.content_type) for f in photos[:MAX_IMAGES]]
            payload = {"text": clipped or None, "images": len(images), "today": today.isoformat(), "output_schema": SCHEMA}
            res = ai_gemini.generate_json(INSTRUCTION, payload, SCHEMA, images=images or None, max_output_tokens=2048, model=model,
                                          purpose="assign_import", list_key="tasks")
            run = AiRun(purpose="assign_import", input_hash=key, prompt_version=PROMPT_VERSION, model=res.model,
                        input_json=json.dumps({"text": clipped or None, "image_hashes": [f.sha256 for f in photos]}, ensure_ascii=False)[:20000],
                        input_tokens=res.input_tokens, output_tokens=res.output_tokens, thinking_tokens=res.thinking_tokens,
                        cost_usd=ai_gemini.cost_usd(res.input_tokens, res.output_tokens, res.thinking_tokens), latency_ms=res.latency_ms,
                        status="ok" if res.ok else ("partial" if res.partial else "error"),
                        output_json=json.dumps(res.data, ensure_ascii=False) if (res.ok or res.partial) else None,
                        error=None if res.ok else f"[{res.code}] {res.error or '실패'}"[:300])
            if res.diag.get("code") != "ok" or res.attempts > 1:
                run.warnings = json.dumps([f"응답 진단: {json.dumps(res.diag, ensure_ascii=False)[:1500]}"], ensure_ascii=False)
            db.add(run)
            db.flush()
            add_run(d, run.id)
            took = f"{res.latency_ms / 1000:.1f}초, 토큰 {res.input_tokens}+{res.output_tokens}"
            if res.ok:
                set_stage(d, "ai", "done", took)
                raw = res.data or {}
            elif res.partial:
                set_stage(d, "ai", "failed", f"{res.error} 읽은 것만 넣었어요. ({took})")
                d.error = f"{res.error} AI가 읽은 일부만 넣었어요. 빠진 과제는 직접 넣어 주세요."
                raw = res.data or {}
            else:
                set_stage(d, "ai", "failed", f"{res.error} ({took})")
                d.error = f"{res.error} 쓴 글과 파일은 그대로 있어요. 직접 고치거나 다시 시도해 주세요."
        if raw is not None:
            ai_rows = ai_rows_from(raw, 0, today, nl)
            ai_ok = True
        if not ai_ok and ambiguous:
            # Keep every line the teacher wrote, even when AI could not split it.
            ai_rows = []
            for i, line in enumerate(ambiguous):
                x = P.parse_line(line) or P.Draft(title=line, raw=line)
                r = to_row(x, f"u{i + 1}", "text", today, nl)
                r["warnings"] = []
                r["_unsplit"] = True
                ai_rows.append(r)
        if raw is not None and not ai_rows and not rows:
            notes.append("과제를 찾지 못했어요. 사진이 흐리거나 과제가 아닌 내용일 수 있어요.")

    if ai_rows:
        at = slot if slot is not None else len(rows)
        rows = rows[:at] + ai_rows + rows[at:]
    rows = link_files(rows, by_name, today)
    if common_due:
        due, word = P.resolve_due_ctx(common_due, today, nl)
        for r in rows:
            if not r.get("due_at") and not r.get("due_text"):
                r["due_at"] = due.isoformat() if due else None
                r["due_text"] = word
    books = student_books(db, d.student_id) if any(r.get("_past_ref") for r in rows) else []
    for r in rows:
        if r.pop("_past_ref", False):
            r["related"] = find_related(db, d.student_id, r, books)
    for i, r in enumerate(rows):
        r["key"] = r["key"] if r["key"] not in {x["key"] for x in rows[:i]} else f"{r['key']}_{i}"

    set_stage(d, "match", "running")
    db.commit()
    flags = [(r.pop("_unsplit", False), r.pop("_generic", False), r.pop("_attach_ref", False)) for r in rows]
    rows = annotate(db, d.student_id, rows)
    for r, (unsplit, generic, attach_ref) in zip(rows, flags):
        if unsplit:
            r["warnings"].insert(0, "AI 없이 한 줄 그대로 넣었어요. 여러 과제면 나눠 주세요.")
        if generic:
            r["warnings"].insert(0, "파일 이름으로는 과제 이름을 알 수 없어요. 이름을 넣어 주세요.")
        if attach_ref and not r["files"]:
            r["warnings"].append("'첨부'라고 했는데 맞는 파일이 없어요. 파일을 같이 올려 주세요.")
    set_stage(d, "match", "done", f"과제 {len(rows)}개, 확인할 것 {sum(1 for r in rows if r['warnings'])}개")
    d.items = json.dumps(rows, ensure_ascii=False)
    d.notes = json.dumps(notes, ensure_ascii=False)
    d.status = "failed" if (d.error and not rows) else "ready"
    db.commit()


def run_in_background(import_id: int, force: bool, use_ai: bool) -> None:
    from . import database
    db = database.SessionLocal()
    try:
        analyze(db, get_draft(db, import_id), force=force, use_ai=use_ai)
    except Exception as exc:
        logger.exception("assignment import %s failed", import_id)
        db.rollback()
        d = db.query(AssignmentImport).filter(AssignmentImport.id == import_id).first()
        if d is not None:
            d.status = "failed"
            d.error = f"분석 중 문제가 생겼어요 ({type(exc).__name__}). 직접 입력하거나 다시 시도해 주세요."
            db.commit()
    finally:
        db.close()


def start(db: Session, d: AssignmentImport, tasks: BackgroundTasks, force=False, use_ai=True) -> None:
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="이미 분석 중이에요.")
    d.status = "analyzing"
    d.error = None
    d.stages = json.dumps(fresh_stages(), ensure_ascii=False)
    db.commit()
    tasks.add_task(run_in_background, d.id, force, use_ai)


async def read_image(f: UploadFile) -> tuple:
    ctype = (f.content_type or "").lower()
    if not ctype.startswith("image/") and not (f.filename or "").lower().endswith(".pdf") and ctype != "application/pdf":
        raise HTTPException(status_code=415, detail=f"{f.filename}: 사진이나 PDF만 올릴 수 있어요.")
    if (f.filename or "").lower().endswith(".pdf"):
        ctype = "application/pdf"
    data = await f.read()
    if not data:
        raise HTTPException(status_code=422, detail=f"{f.filename}: 빈 파일이에요.")
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail=f"{f.filename}: 파일 하나는 20MB까지예요.")
    return ctype, data


# ---------------------------------------------------------------- endpoints


@router.post("/admin/assignment-imports", response_model=DraftOut, status_code=201)
async def admin_create_assignment_import(
    tasks: BackgroundTasks,
    student_id: int = Form(...),
    text: Optional[str] = Form(None),
    use_ai: bool = Form(True),
    files: List[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
):
    get_student_or_404(db, student_id)
    files = [f for f in files if f.filename]
    if len(files) > MAX_FILES:
        raise HTTPException(status_code=422, detail=f"파일은 한 번에 {MAX_FILES}개까지예요.")
    if not (text and text.strip()) and not files:
        raise HTTPException(status_code=422, detail="숙제 내용을 쓰거나 파일을 올려 주세요.")
    d = AssignmentImport(student_id=student_id, status="draft", source_text=(text or "")[:50_000] or None, items="[]", stages=json.dumps(fresh_stages(), ensure_ascii=False))
    db.add(d)
    for f in files:
        ctype, data = await read_image(f)
        d.files.append(AssignmentImportFile(file_name=(f.filename or "image")[:200], content_type=ctype, size=len(data), sha256=hashlib.sha256(data).hexdigest()))
        d.files[-1].data = data
    db.commit()
    start(db, d, tasks, use_ai=use_ai)
    return draft_out(db, get_draft(db, d.id))


@router.get("/admin/assignment-imports/{import_id}", response_model=DraftOut)
def admin_get_assignment_import(import_id: int, db: Session = Depends(get_db)):
    return draft_out(db, get_draft(db, import_id))


@router.get("/admin/assignment-imports/{import_id}/files/{file_id}")
def admin_assignment_import_file(import_id: int, file_id: int, db: Session = Depends(get_db)):
    f = db.query(AssignmentImportFile).filter(AssignmentImportFile.id == file_id, AssignmentImportFile.import_id == import_id).first()
    if f is None:
        raise HTTPException(status_code=404, detail="파일을 찾을 수 없어요.")
    return Response(content=f.data, media_type=f.content_type)


class SaveIn(BaseModel):
    items: List[Row]


@router.put("/admin/assignment-imports/{import_id}", response_model=DraftOut)
def admin_save_assignment_import(import_id: int, payload: SaveIn, db: Session = Depends(get_db)):
    """편집한 표를 저장하고 교재·중복을 다시 맞춰요 (과제는 만들지 않아요)."""
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="이미 등록한 목록이에요.")
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="분석이 끝난 뒤에 저장할 수 있어요.")
    d.items = json.dumps(annotate(db, d.student_id, [r.model_dump(mode="json") for r in payload.items]), ensure_ascii=False)
    if d.status in ("draft", "failed"):
        d.status = "ready"
    db.commit()
    return draft_out(db, get_draft(db, import_id))


class RowMockIn(BaseModel):
    key: str
    file_id: Optional[int] = None


class RowMockOut(BaseModel):
    mock_import_id: int


@router.post("/admin/assignment-imports/{import_id}/mock-import", response_model=RowMockOut, status_code=201)
def admin_row_mock_import(import_id: int, payload: RowMockIn, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """A 모의고사 row with no registered 시험지: start 시험지 가져오기 from the PDF on that row, right here.

    Only the 시험지 draft is made; the 시험지 is registered from its own review, and the homework only at 등록.
    """
    from .models_mock_import import MockImport, MockImportFile
    from . import v2_mock_import as M
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="이미 등록한 목록이에요.")
    row = next((r for r in jload(d.items, []) if r.get("key") == payload.key), None)
    if row is None:
        raise HTTPException(status_code=404, detail="그 줄을 찾을 수 없어요. 새로고침해 주세요.")
    ids = [payload.file_id] if payload.file_id else row.get("files") or []
    f = next((x for x in d.files if x.id in ids and x.content_type == "application/pdf"), None) or next((x for x in d.files if x.id in ids), None)
    if f is None:
        raise HTTPException(status_code=422, detail="시험지 PDF를 이 줄에 붙이거나 새로 올려 주세요.")
    title = (row.get("mock_name") or row.get("title") or "").strip()[:120] or None
    meta = M.Meta(title=title)
    m = MockImport(scope="student", student_id=d.student_id, title=title, status="draft", source_text=None,
                   options=json.dumps({"use_ai": True}), meta=json.dumps(meta.model_dump(mode="json"), ensure_ascii=False),
                   questions="[]", stages=json.dumps(M.fresh_stages(), ensure_ascii=False))
    db.add(m)
    blob = db.query(AssignmentImportFile.data).filter(AssignmentImportFile.id == f.id).scalar()
    m.files.append(MockImportFile(purpose="paper", file_name=f.file_name, content_type=f.content_type, size=f.size, sha256=f.sha256))
    m.files[-1].data = blob
    db.commit()
    M.start(db, m, tasks, use_ai=True)
    return RowMockOut(mock_import_id=m.id)


class ReIn(BaseModel):
    force: bool = False


@router.post("/admin/assignment-imports/{import_id}/analyze", response_model=DraftOut)
def admin_reanalyze_assignment_import(import_id: int, payload: ReIn, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    d = get_draft(db, import_id)
    if d.status == "done":
        raise HTTPException(status_code=409, detail="이미 등록한 목록이에요.")
    start(db, d, tasks, force=payload.force)
    return draft_out(db, get_draft(db, import_id))


class CommitIn(BaseModel):
    items: List[Row]
    common_due_at: Optional[datetime] = None
    lesson_id: Optional[int] = None


class CommitOut(BaseModel):
    created: List[AssignmentOut]
    message: str


def create_rows(db: Session, d: AssignmentImport, payload: CommitIn) -> tuple:
    """Make the chosen rows as homework, without committing. Returns (created ids, what was filled in).

    Raises HTTPException (422/409) before anything is written when a row cannot be made; the caller
    commits, so 수업 마무리 can save its 리포트 and these rows in one transaction."""
    from .v2_fixpatch import create_fixpatch

    if d.status == "done":
        ids = jload(d.created_ids, [])
        raise HTTPException(status_code=409, detail={"message": f"이미 {len(ids)}개를 등록한 목록이에요. 다시 만들지 않았어요.", "created_ids": ids})
    if d.status == "analyzing":
        raise HTTPException(status_code=409, detail="분석이 끝난 뒤에 등록할 수 있어요.")
    rows = [r for r in payload.items if r.include]
    if not rows:
        raise HTTPException(status_code=422, detail="등록할 과제를 하나 이상 골라 주세요.")
    exams = {e["id"]: e for e in student_exams(db, d.student_id)}
    book_list = student_books(db, d.student_id)
    books = {b["id"] for b in book_list}
    # Blank titles can use the source line or selected textbook range. Dates are never
    # inferred: the teacher must provide a row date or explicitly apply a common date.
    filled: List[str] = []
    fallback_due = payload.common_due_at
    missing_due = [r.key for r in rows if not r.due_at and fallback_due is None]
    if missing_due:
        raise HTTPException(status_code=422, detail={
            "message": "마감이 명시되지 않은 과제가 있어요. 각 과제의 마감이나 공통 마감을 지정해 주세요. 아무것도 만들지 않았어요.",
            "errors": {key: "마감 또는 공통 마감을 지정해 주세요." for key in missing_due},
        })
    unlinked_mock = 0
    for r in rows:
        if r.kind == "mock" and r.mock_exam_id not in exams:
            r.mock_exam_id = None
            unlinked_mock += 1
        if not r.title.strip():
            book = next((b for b in book_list if b["id"] == r.textbook_id), None)
            rng = f" p.{r.page_from}–{r.page_to or r.page_from}" if r.page_from else ""
            source_title = ((book["short_title"] or book["title"]) + rng if book else (P.clean_line(r.line or "") or r.mock_name or "")).strip()
            if not source_title:
                raise HTTPException(status_code=422, detail={
                    "message": "과제 내용이 비어 있어요. 내용을 입력해 주세요. 아무것도 만들지 않았어요.",
                    "errors": {r.key: "과제 이름 또는 원문 내용이 필요해요."},
                })
            r.title = source_title[:150]
    if unlinked_mock:
        filled.append(f"시험지 미연결 모의고사 {unlinked_mock}개는 과제 수정에서 나중에 연결할 수 있어요")
    errors: Dict[str, str] = {}
    for r in rows:
        if r.kind == "mock" and r.mock_exam_id is not None and exams[r.mock_exam_id]["taken"]:
            errors[r.key] = "이미 받은 모의고사예요."
        elif r.textbook_id and r.textbook_id not in books:
            errors[r.key] = "이 학생 교재가 아니에요."
    mocks = [r.mock_exam_id for r in rows if r.kind == "mock" and r.mock_exam_id is not None]
    if len(mocks) != len(set(mocks)):
        for r in rows:
            if r.kind == "mock" and r.mock_exam_id is not None and mocks.count(r.mock_exam_id) > 1:
                errors.setdefault(r.key, "같은 모의고사가 두 번 들어 있어요.")
    if errors:
        raise HTTPException(status_code=422, detail={"message": f"{len(errors)}개 줄을 고쳐야 등록할 수 있어요. 아무것도 만들지 않았어요.", "errors": errors})

    created: List[int] = []
    files_by_id = {f.id: f for f in d.files}
    for r in rows:
        due = to_utc(r.due_at or fallback_due)
        rng = None
        if r.textbook_id and r.kind != "mock":
            rng = TextbookRange(textbook_id=r.textbook_id, unit=r.unit, page_from=r.page_from, page_to=r.page_to or r.page_from, problems=r.problems)
            check_range(db, rng)
        desc = (r.instructions or "").strip()[:300] or None
        if r.kind in ("FIX", "PATCH"):
            name = r.title.strip()
            import re as _re

            name = _re.sub(r"^(FIX|PATCH|픽스|패치)\s*#?\s*\d{1,3}\s*", "", name, flags=_re.I).strip() or name
            a = create_fixpatch(db, student_id=d.student_id, series=r.kind, name=name, due_at=due, description=desc, lesson_id=payload.lesson_id, textbook=rng)
        elif r.kind == "mock":
            a = Assignment(student_id=d.student_id, lesson_id=payload.lesson_id, title=r.title.strip()[:150], description=desc, due_at=due)
            db.add(a)
            db.flush()
            db.add(MockTask(assignment_id=a.id, exam_id=r.mock_exam_id, result_modes="answers", note_mode="none", note_scope="wrong", result_due_at=due))
            if r.mock_exam_id is not None:
                db.add(MockAttempt(exam_id=r.mock_exam_id, student_id=d.student_id, assignment_id=a.id))
        else:
            a = Assignment(student_id=d.student_id, lesson_id=payload.lesson_id, title=r.title.strip()[:150], description=desc, due_at=due)
            db.add(a)
            db.flush()
            if rng is not None:
                attach_textbook(db, a, rng)
        if r.priority:
            a.priority = r.priority
        for fid in dict.fromkeys(r.files):
            f = files_by_id.get(fid)
            if f is None:
                raise HTTPException(status_code=422, detail={"message": "첨부 파일을 찾을 수 없어요. 아무것도 만들지 않았어요.", "errors": {r.key: "첨부 파일이 없어요."}})
            blob = db.query(AssignmentImportFile.data).filter(AssignmentImportFile.id == f.id).scalar()
            db.add(AssignmentMaterial(assignment_id=a.id, file_name=f.file_name[:200], content_type=f.content_type, size=f.size, data=blob))
        db.flush()  # FIX/PATCH numbers of the next row see this one
        created.append(a.id)
    d.created_ids = json.dumps(created)
    d.items = json.dumps([r.model_dump(mode="json") for r in payload.items], ensure_ascii=False)
    d.status = "done"
    return created, filled


@router.post("/admin/assignment-imports/{import_id}/commit", response_model=CommitOut)
def admin_commit_assignment_import(import_id: int, payload: CommitIn, db: Session = Depends(get_db)):
    """고른 과제를 한 번에 등록. 하나라도 문제가 있으면 아무것도 만들지 않고 어떤 줄인지 알려 줘요."""
    d = get_draft(db, import_id)
    try:
        created, filled = create_rows(db, d, payload)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    except Exception:
        db.rollback()
        logger.exception("assignment import commit %s failed", import_id)
        raise HTTPException(status_code=500, detail="등록하다 문제가 생겨서 하나도 만들지 않았어요. 다시 시도해 주세요.")
    db.expire_all()
    msg = f"과제 {len(created)}개를 등록했어요." + (f" ({', '.join(filled)} 넣었어요.)" if filled else "")
    return CommitOut(created=[assignment_out(get_assignment_or_404(db, i)) for i in created], message=msg)
