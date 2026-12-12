"""AIMON 2.1 — one box for the teacher: write what you want (and attach files), AIMON does the rest.

POST /v2/admin/assist reads the sentence without AI (assist_parse):
- 과제 등록 ("올림포스 82~86쪽 풀기", files only, …) → an assignment-import draft (v2_assignment_import):
  parser first, Gemini only for photos and lines it cannot split. Nothing is created until 등록.
- 과제 수정 ("윤지 숙제 전부 내일까지 연장", "방금 올린 패치 주리한테도 줘", …) → a plan: which homework,
  what changes (before → after). Nothing changes until POST /v2/admin/assist/execute, which returns
  an undo for every action that can be undone.
- 다른 일 (수업 일정, 수업 기록, 모의고사 점수) → where to do it, with the text kept.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import date, datetime, timedelta
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel
from ..orm import Session

from . import assign_parse as P
from . import assist_parse as A
from .database import get_db
from .models import Student
from .models_assign_import import AssignmentImport, AssignmentImportFile
from .models_calendar import AssignmentMaterial
from .models_mock import MockTask
from .models_plus import FixPatch
from .models_v2 import Assignment, Lesson
from .v2 import KST, aware, get_assignment_or_404, now_utc, to_utc
from .v2_assign import BulkIn, CopyIn, admin_bulk_assignments, admin_duplicate_assignment
from .v2_assignment_import import (
    MAX_FILES,
    DraftOut,
    admin_create_assignment_import,
    next_lesson_at,
    read_image,
    student_books,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v2", tags=["v2-assist"])

Action = Literal["due", "set_dues", "cancel", "restore", "delete", "undelete", "hide", "unhide", "priority", "set_priorities", "duplicate", "repeat", "replace_files"]

LABEL = {
    "due": "마감 바꾸기", "cancel": "취소", "delete": "삭제", "hide": "숨기기", "unhide": "다시 보이기", "priority": "중요 표시",
    "duplicate": "다른 학생에게 복제", "repeat": "한 번 더 내기", "replace_files": "첨부 파일 바꾸기",
}
ROUTES = {
    "lesson_change": ("수업 일정 바꾸기", "calendar", "수업 일정은 캘린더에서 바꿔요. 말로 바꾸는 기능은 준비 중이에요."),
    "lesson_note": ("수업 기록 남기기", "lessons", "수업 기록은 학생의 수업·리포트에서 남겨요. 말로 남기는 기능은 준비 중이에요."),
    "mock_result": ("모의고사 결과 넣기", "mock", "모의고사 결과는 학생의 모의고사 탭에서 넣어요. 말로 넣는 기능은 준비 중이에요."),
}


class PlanItem(BaseModel):
    id: int
    student_id: int
    student_name: str
    title: str
    due_at: Optional[datetime]
    status: str
    priority: Optional[str]
    hidden: bool
    cancelled: bool
    selected: bool
    after: Optional[str] = None  # what it becomes, in words


class Plan(BaseModel):
    action: Action
    label: str
    summary: str
    items: List[PlanItem]
    params: dict = {}
    warnings: List[str] = []


class RouteOut(BaseModel):
    intent: str
    label: str
    href: str
    student_id: Optional[int]


class Pick(BaseModel):
    id: int
    name: str


class AssistOut(BaseModel):
    mode: Literal["register", "edit", "route", "need_student"]
    message: str
    text: str
    draft: Optional[DraftOut] = None
    plan: Optional[Plan] = None
    route: Optional[RouteOut] = None
    candidates: List[Pick] = []


# ---------------------------------------------------------------- helpers


def roster(db: Session) -> List[dict]:
    left = set()
    try:
        from .models_students import StudentProfile

        left = {p.student_id for p in db.query(StudentProfile).filter(StudentProfile.status == "left").all()}
    except Exception:  # profiles table missing (old DB): everyone counts
        pass
    return [{"id": s.id, "name": s.name} for s in db.query(Student).order_by(Student.name).all() if s.id not in left]


def names_of(students: List[dict]) -> List[str]:
    out = []
    for s in students:
        n = s["name"].strip()
        out += [n] + ([n[1:]] if len(n) == 3 else [])
    return out


def kst_words(dt: Optional[datetime]) -> str:
    if dt is None:
        return "마감 없음"
    k = aware(dt).astimezone(KST)
    return f"{k.month}/{k.day}({'월화수목금토일'[k.weekday()]}) {k.hour:02d}:{k.minute:02d}"


def fix_series(db: Session, ids: List[int]) -> Dict[int, str]:
    return {fp.assignment_id: fp.series for fp in db.query(FixPatch).filter(FixPatch.assignment_id.in_(ids or [0])).all()}


def mock_ids(db: Session, ids: List[int]) -> set:
    return {t.assignment_id for t in db.query(MockTask).filter(MockTask.assignment_id.in_(ids or [0])).all()}


def latest_batch(rows: List[Assignment]) -> List[Assignment]:
    """Homework made together: the newest one and everything made within 3 minutes before it."""
    if not rows:
        return []
    newest = max(aware(a.created_at) for a in rows)
    return [a for a in rows if newest - aware(a.created_at) <= timedelta(minutes=3)]


def last_lesson_homework(db: Session, student_id: int, pool: List[Assignment]) -> List[Assignment]:
    now = now_utc()
    lesson = db.query(Lesson).filter(Lesson.student_id == student_id, Lesson.starts_at < now).order_by(Lesson.starts_at.desc()).first()
    if lesson is None:
        return []
    linked = [a for a in pool if a.lesson_id == lesson.id]
    if linked:
        return linked
    start = aware(lesson.starts_at) - timedelta(hours=2)
    end = aware(lesson.ends_at) + timedelta(hours=12)
    return [a for a in pool if start <= aware(a.created_at) <= end]


def match_words(db: Session, a: Assignment, words: List[str], books_by_id: Dict[int, dict]) -> bool:
    title = P.norm(a.title)
    ref = a.textbook_ref
    book = books_by_id.get(ref.textbook_id) if ref else None
    for w in words:
        nw = P.norm(w)
        if not nw:
            continue
        if nw in title:
            return True
        if book and any(nw in P.norm(x or "") or P.norm(x or "") in nw for x in (book.get("title"), book.get("short_title")) if x):
            return True
    return False


# ---------------------------------------------------------------- plan


def build_plan(db: Session, text: str, it: A.Intent, sources: List[dict], targets: List[dict], last_ids: List[int],
               files: Optional[List[AssignmentImportFile]] = None, import_id: Optional[int] = None) -> Plan:
    warnings: List[str] = []
    sids = [s["id"] for s in sources]
    q = db.query(Assignment)
    if sids:
        q = q.filter(Assignment.student_id.in_(sids))
    pool = q.order_by(Assignment.id.desc()).limit(400).all()
    names = {s["id"]: s["name"] for s in roster(db)}
    open_pool = [a for a in pool if a.status != "done" and a.cancelled_at is None] if it.kind not in ("unhide",) else [a for a in pool if a.hidden_at]
    if it.kind in ("cancel",):
        open_pool = [a for a in pool if a.cancelled_at is None]

    chosen: List[Assignment] = []
    if it.scope == "recent":
        recent = [a for a in pool if a.id in set(last_ids)] if last_ids else []
        chosen = recent or latest_batch(pool)
    elif it.scope == "last_lesson":
        for sid in sids or list({a.student_id for a in pool[:1]}):
            chosen += last_lesson_homework(db, sid, [a for a in pool if a.student_id == sid])
        if not chosen:
            warnings.append("지난 수업에 낸 과제를 찾지 못했어요. 아래에서 골라 주세요.")
    elif it.scope == "all":
        chosen = open_pool if sids else []
        if not sids:
            warnings.append("누구 과제인지 몰라서 고르지 않았어요. 학생 이름을 넣거나 아래에서 골라 주세요.")
    # narrow by 종류 (패치·픽스·모의고사) and words (교재·제목)
    base = chosen if it.scope in ("recent", "last_lesson", "all") and chosen else open_pool
    narrowed = base
    if it.kinds:
        ser = fix_series(db, [a.id for a in base])
        mocks = mock_ids(db, [a.id for a in base])
        narrowed = [a for a in narrowed if any((k == "mock" and a.id in mocks) or ser.get(a.id) == k for k in it.kinds)]
    if it.words:
        books = {b["id"]: b for sid in {a.student_id for a in narrowed} for b in student_books(db, sid)}
        by_words = [a for a in narrowed if match_words(db, a, it.words, books)]
        if by_words or not (it.kinds or it.scope in ("recent", "last_lesson", "all")):
            narrowed = by_words
    if it.kinds or it.words:
        chosen = narrowed
    elif it.scope == "keyword":
        chosen = []
    if it.kind == "replace_files" and len(chosen) > 1:
        chosen = chosen[:1]
    chosen_ids = {a.id for a in chosen}
    if not chosen_ids and not warnings:
        warnings.append("어떤 과제인지 정확히 못 찾았어요. 아래에서 골라 주세요.")
    shown = chosen + [a for a in (open_pool if it.kind != "unhide" else pool) if a.id not in chosen_ids][: max(0, 30 - len(chosen))]

    params: dict = {}
    after = None
    today = datetime.now(KST).date()
    if it.kind == "due":
        if it.relative_days:
            params["relative_days"] = it.relative_days
            after = f"{it.relative_days}일 뒤로"
        else:
            nl = next_lesson_at(db, sids[0]) if len(sids) == 1 else None
            due, word = P.resolve_due_ctx(text, today, nl)
            if due is None:
                warnings.append("새 마감을 읽지 못했어요. 날짜를 골라 주세요." if word != "다음 수업 전" else "캘린더에 다음 수업이 없어요. 날짜를 골라 주세요.")
            else:
                params["due_at"] = due.isoformat()
                after = kst_words(due)
    elif it.kind == "priority":
        params["priority"] = it.priority
        after = "중요" if it.priority == "high" else "보통"
    elif it.kind in ("duplicate", "repeat"):
        tids = [t["id"] for t in targets] if it.kind == "duplicate" else []
        if it.kind == "duplicate" and not tids:
            warnings.append("누구에게 줄지 못 읽었어요. 학생 이름을 넣어 주세요.")
        params["student_ids"] = tids
        nl = next_lesson_at(db, tids[0] if tids else (sids[0] if sids else (chosen[0].student_id if chosen else 0))) if (tids or sids or chosen) else None
        due, word = P.resolve_due_ctx(text, today, nl)
        if due is None and nl is not None:
            due, word = nl, "다음 수업 전"
        if due is not None:
            params["due_at"] = due.isoformat()
        after = (", ".join(t["name"] for t in targets) + "에게" if tids else "같은 학생에게 새로") + (f", 마감 {kst_words(due)}" if due else ", 마감은 그대로")
    elif it.kind == "replace_files":
        params["import_id"] = import_id
        params["file_ids"] = [f.id for f in files or []]
        after = "첨부: " + ", ".join(f.file_name for f in files or [])
    else:
        after = {"cancel": "취소", "delete": "삭제", "hide": "숨김", "unhide": "다시 보임"}.get(it.kind)

    items = [
        PlanItem(id=a.id, student_id=a.student_id, student_name=names.get(a.student_id, ""), title=a.title, due_at=a.due_at, status=a.status,
                 priority=a.priority, hidden=a.hidden_at is not None, cancelled=a.cancelled_at is not None, selected=a.id in chosen_ids,
                 after=(f"{kst_words(a.due_at + timedelta(days=it.relative_days))}" if it.kind == "due" and it.relative_days and a.due_at else after) if a.id in chosen_ids else None)
        for a in shown
    ]
    who = ", ".join(s["name"] for s in sources) or "고른"
    n = len(chosen_ids)
    summary = f"{who} 과제 {n}개: {LABEL[it.kind]}" + (f" ({after})" if after and it.kind in ("due", "priority") and not it.relative_days else "")
    if it.kind == "due" and it.relative_days:
        summary = f"{who} 과제 {n}개 마감을 {it.relative_days}일 미뤄요"
    if it.kind == "duplicate":
        summary = f"과제 {n}개를 {after.split(',')[0]} 복제해요" if targets else f"과제 {n}개 복제: 받을 학생을 골라 주세요"
    if it.kind == "repeat":
        summary = f"과제 {n}개를 같은 학생에게 한 번 더 내요"
    if it.kind in ("delete", "cancel"):
        warnings.append("제출·채점 기록은 지우지 않고 남겨요. 실행 뒤 되돌릴 수 있어요.")
    return Plan(action=it.kind, label=LABEL[it.kind], summary=summary, items=items, params=params, warnings=warnings)


# ---------------------------------------------------------------- endpoints


@router.post("/admin/assist", response_model=AssistOut)
async def admin_assist(
    tasks: BackgroundTasks,
    text: str = Form(""),
    student_id: Optional[int] = Form(None),
    last_ids: Optional[str] = Form(None),
    use_ai: bool = Form(True),
    files: List[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
):
    text = (text or "").strip()[:20_000]
    files = [f for f in files if f.filename]
    if not text and not files:
        raise HTTPException(status_code=422, detail="할 일을 쓰거나 파일을 올려 주세요.")
    if len(files) > MAX_FILES:
        raise HTTPException(status_code=422, detail=f"파일은 한 번에 {MAX_FILES}개까지예요.")
    people = roster(db)
    if student_id is not None and not any(p["id"] == student_id for p in people):
        st = db.query(Student).filter(Student.id == student_id).first()
        if st is None:
            raise HTTPException(status_code=404, detail="학생을 찾을 수 없어요.")
        people.append({"id": st.id, "name": st.name})
    found = A.find_students(text, people)
    # "주리한테도 줘": names right before 한테/에게 are who receives
    targets, sources = [], []
    for s, pos in found:
        after = text[pos:pos + len(s["name"]) + 5]
        (targets if re.search(r"한테|에게", after) else sources).append(s)
    it = A.read_intent(text, has_files=bool(files), names=names_of([s for s, _ in found]))
    current = next((p for p in people if p["id"] == student_id), None)
    if not sources and current is not None and current not in targets:
        sources = [current]
    ids = [int(x) for x in (last_ids or "").split(",") if x.strip().isdigit()][:200]

    if it.kind == "route":
        label, tab, message = ROUTES[it.route]
        who = sources[0] if sources else (targets[0] if targets else None)
        href = f"/v2/teacher/students/{who['id']}?tab={tab}" if who else ("/v2/teacher" if tab == "calendar" else "/v2/teacher/students")
        return AssistOut(mode="route", message=message, text=text, route=RouteOut(intent=it.route, label=label, href=href, student_id=who["id"] if who else None))

    if it.kind == "register":
        uniq = {s["id"]: s for s in sources + targets}
        if student_id is not None:
            sid = student_id
        elif len(uniq) == 1:
            sid = next(iter(uniq))
        else:
            cands = list(uniq.values())
            msg = "누구 과제인지 골라 주세요." if not cands else "학생이 여러 명이에요. 한 명씩 등록해요. 누구 과제인가요?"
            return AssistOut(mode="need_student", message=msg, text=text, candidates=[Pick(**c) for c in cands])
        draft = await admin_create_assignment_import(tasks, student_id=sid, text=text or None, use_ai=use_ai, files=files, db=db)
        return AssistOut(mode="register", message="과제로 나누는 중이에요. 확인하고 등록해 주세요.", text=text, draft=draft)

    # edits: files only matter for "파일 교체"; keep them in an import so execute can use them
    stored: List[AssignmentImportFile] = []
    import_id = None
    if it.kind == "replace_files":
        owners = sources or targets or ([current] if current else [])
        owner = owners[0] if owners else None
        if owner is None and ids:
            a = db.query(Assignment).filter(Assignment.id == ids[0]).first()
            owner = {"id": a.student_id} if a else None
        if owner is None:
            return AssistOut(mode="need_student", message="누구 과제의 파일을 바꿀까요?", text=text, candidates=[])
        d = AssignmentImport(student_id=owner["id"], status="files", source_text=text[:2000], items="[]", stages="[]")
        db.add(d)
        for f in files:
            ctype, data = await read_image(f)
            d.files.append(AssignmentImportFile(file_name=(f.filename or "file")[:200], content_type=ctype, size=len(data), sha256=hashlib.sha256(data).hexdigest()))
            d.files[-1].data = data
        db.commit()
        stored, import_id = list(d.files), d.id
    plan = build_plan(db, text, it, sources, targets, ids, stored, import_id)
    return AssistOut(mode="edit", message=plan.summary, text=text, plan=plan)


class ExecIn(BaseModel):
    action: Action
    ids: List[int]
    params: dict = {}


class ExecOut(BaseModel):
    message: str
    changed_ids: List[int]
    created_ids: List[int] = []
    undo: Optional[ExecIn] = None


def _due(v) -> datetime:
    try:
        t = str(v).strip()
        return to_utc(datetime.fromisoformat(t[:-1] + "+00:00" if t.endswith("Z") else t))  # Python < 3.11 has no "Z"
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="마감 날짜를 읽지 못했어요.")


@router.post("/admin/assist/execute", response_model=ExecOut)
def admin_assist_execute(payload: ExecIn, db: Session = Depends(get_db)):
    """확인한 계획만 실행. 한 개라도 없는 과제가 있으면 아무것도 바꾸지 않아요."""
    ids = list(dict.fromkeys(payload.ids))
    act, p = payload.action, payload.params or {}
    if act != "set_dues" and act != "set_priorities" and not ids:
        raise HTTPException(status_code=422, detail="과제를 하나 이상 골라 주세요.")
    if len(ids) > 200:
        raise HTTPException(status_code=422, detail="한 번에 200개까지 바꿀 수 있어요.")
    rows = db.query(Assignment).execution_options(include_removed_assignments=act == "undelete").filter(Assignment.id.in_(ids or [0])).all()
    if len(rows) != len(ids):
        raise HTTPException(status_code=404, detail="찾을 수 없는 과제가 있어요. 새로고침해 주세요.")
    by_id = {a.id: a for a in rows}

    if act in ("cancel", "restore", "delete", "undelete", "hide", "unhide"):
        out = admin_bulk_assignments(BulkIn(ids=ids, action=act, reason=p.get("reason")), db=db)
        back = {"cancel": "restore", "restore": "cancel", "delete": "undelete", "undelete": "delete", "hide": "unhide", "unhide": "hide"}[act]
        return ExecOut(message=out.message, changed_ids=ids, undo=ExecIn(action=back, ids=ids))

    if act == "due":
        before = {str(a.id): aware(a.due_at).isoformat() if a.due_at else None for a in rows}
        if p.get("relative_days"):
            n = int(p["relative_days"])
            if not 1 <= n <= 60:
                raise HTTPException(status_code=422, detail="1~60일만 미룰 수 있어요.")
            dues = {a.id: aware(a.due_at) + timedelta(days=n) for a in rows if a.due_at}
        else:
            due = _due(p.get("due_at"))
            dues = {a.id: due for a in rows}
        for aid, due in dues.items():
            _set_due(db, by_id[aid], due)
        db.commit()
        return ExecOut(message=f"{len(dues)}개 과제 마감을 바꿨어요.", changed_ids=list(dues), undo=ExecIn(action="set_dues", ids=list(dues), params={"dues": before}))

    if act == "set_dues":
        dues = p.get("dues") or {}
        for aid in ids:
            if dues.get(str(aid)):
                _set_due(db, by_id[aid], _due(dues[str(aid)]))
        db.commit()
        return ExecOut(message="마감을 되돌렸어요.", changed_ids=ids)

    if act == "priority":
        pr = p.get("priority")
        if pr not in ("high", "low", "normal"):
            raise HTTPException(status_code=422, detail="중요도를 골라 주세요.")
        before = {str(a.id): a.priority or "normal" for a in rows}
        for a in rows:
            a.priority = None if pr == "normal" else pr
        db.commit()
        return ExecOut(message=f"{len(rows)}개 과제를 {'중요로 표시했어요' if pr == 'high' else '보통으로 바꿨어요'}.", changed_ids=ids,
                       undo=ExecIn(action="set_priorities", ids=ids, params={"priorities": before}))

    if act == "set_priorities":
        pri = p.get("priorities") or {}
        for a in rows:
            v = pri.get(str(a.id), "normal")
            a.priority = None if v == "normal" else v
        db.commit()
        return ExecOut(message="중요 표시를 되돌렸어요.", changed_ids=ids)

    if act in ("duplicate", "repeat"):
        targets = [int(x) for x in p.get("student_ids") or []] if act == "duplicate" else []
        if act == "duplicate" and not targets:
            raise HTTPException(status_code=422, detail="누구에게 줄지 골라 주세요.")
        due = _due(p["due_at"]) if p.get("due_at") else None
        made: List[int] = []
        for aid in ids:
            res = admin_duplicate_assignment(aid, CopyIn(student_ids=targets, due_at=due, with_materials=True), db=db)
            made += [r.id for r in res]
        return ExecOut(message=f"과제 {len(made)}개를 새로 냈어요.", changed_ids=[], created_ids=made, undo=ExecIn(action="delete", ids=made))

    if act == "replace_files":
        if len(ids) != 1:
            raise HTTPException(status_code=422, detail="파일은 과제 하나씩 바꿀 수 있어요.")
        fids = [int(x) for x in p.get("file_ids") or []]
        files = db.query(AssignmentImportFile).filter(AssignmentImportFile.import_id == p.get("import_id"), AssignmentImportFile.id.in_(fids or [0])).all()
        if not files or len(files) != len(fids):
            raise HTTPException(status_code=422, detail="바꿀 파일을 찾을 수 없어요. 다시 올려 주세요.")
        a = by_id[ids[0]]
        for m in db.query(AssignmentMaterial).filter(AssignmentMaterial.assignment_id == a.id).all():
            db.delete(m)
        for f in files:
            blob = db.query(AssignmentImportFile.data).filter(AssignmentImportFile.id == f.id).scalar()
            db.add(AssignmentMaterial(assignment_id=a.id, file_name=f.file_name, content_type=f.content_type, size=f.size, data=blob))
        imp = db.query(AssignmentImport).filter(AssignmentImport.id == p.get("import_id")).first()
        if imp is not None:
            imp.status = "done"
            imp.created_ids = json.dumps([a.id])
        db.commit()
        return ExecOut(message=f"'{a.title}'의 첨부 파일을 바꿨어요.", changed_ids=[a.id])

    raise HTTPException(status_code=422, detail="할 수 없는 작업이에요.")


def _set_due(db: Session, a: Assignment, due: datetime) -> None:
    a.due_at = due
    task = db.query(MockTask).filter(MockTask.assignment_id == a.id).first()
    if task is not None:
        task.result_due_at = due
