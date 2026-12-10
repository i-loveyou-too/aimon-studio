"""EDUCATION modules: bank (personal question bank), paper (worksheet PDF), grade, solve (web solving),
fix (wrong-answer review, FIX/PATCH), report (period report + parent link).

Grading rules are ported from AIMON 2.x `v2_mock.py` (norm_answer, gradable/verified answers,
points known) — see LEGACY.md. Originals (question images/PDF pages) are kept as files, never re-typed.
Copyright: items carry `rights`; `internal` items (평가원·교육청 원본) stay inside their workspace.
"""

from __future__ import annotations
from ..josa import eul, iga, euro, repr_q

import io
import re
import secrets
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import select

from ..models import Record, StoredFile, now_utc
from ..storage import save, storage
from . import records as R
from .kit import STAFF_ROLES, IdIn, can_see, crud, events_for, my_student_ids, require, subject_check, validate
from .registry import ALL, STAFF, STAFF_ASSIST, BlockDef, Module, ToolContext, ToolError, ToolResult, registry, tool

KST = ZoneInfo("Asia/Seoul")
STU = frozenset({"student"})


class NoProps(BaseModel):
    pass


def _undo_restore(r: Record, before: int) -> Dict[str, Any]:
    return {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}}


# ================================================================ grading (ported from AIMON 2.x)

CIRCLED = {"①": "1", "②": "2", "③": "3", "④": "4", "⑤": "5", "⑥": "6", "⑦": "7", "⑧": "8", "⑨": "9", "⑩": "10"}


def norm_answer(value: Optional[str]) -> str:
    """'③' -> '3', ' 007 ' -> '7', '1/2' stays. Empty means unanswered."""
    if value is None:
        return ""
    v = str(value).strip().replace(" ", "")
    v = CIRCLED.get(v, v)
    if re.fullmatch(r"-?\d+", v):
        v = str(int(v))
    return v


def gradable(item: Dict[str, Any]) -> bool:
    """Only a verified, non-empty answer on a choice/short item is auto-graded."""
    return item.get("answer_status", "verified") == "verified" and item.get("form") in ("choice", "short") \
        and bool(norm_answer(item.get("answer")))


def grade_marks(items: List[Dict[str, Any]], answers: Dict[str, str], overrides: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """items: bank item outputs (with id) in paper order. answers: {item_id: answer}. overrides: {item_id: {correct, points}}.

    Returns marks per item, score (None if any graded item has no points), wrong item ids, items still to grade by hand."""
    overrides = overrides or {}
    marks, got, total, wrong, pending = [], 0, 0, [], []
    scored = True
    for no, it in enumerate(items, 1):
        iid = it["id"]
        mine = norm_answer(answers.get(iid))
        pts = int(it.get("points") or 0)
        correct: Optional[bool] = None
        earned = 0
        if iid in overrides:
            correct = overrides[iid].get("correct")
            earned = int(overrides[iid].get("points", pts if correct else 0) or 0)
        elif gradable(it):
            correct = bool(mine) and mine == norm_answer(it.get("answer"))
            earned = pts if correct else 0
        else:
            pending.append(iid)
        if correct is not None:
            if pts <= 0:
                scored = False
            got += earned
            if not correct:
                wrong.append(iid)
        total += max(pts, 0)
        marks.append({"no": no, "item_id": iid, "mine": mine, "answer": it.get("answer"), "correct": correct,
                      "points": pts, "earned": earned, "unit": it.get("unit", ""), "form": it.get("form")})
    graded = sum(1 for m in marks if m["correct"] is not None)
    return {"marks": marks, "score": got if scored else None, "total": total, "wrong": wrong, "pending": pending,
            "correct_count": sum(1 for m in marks if m["correct"]), "graded_count": graded}


# ================================================================ bank


class ItemData(BaseModel):
    source: str = Field(default="", max_length=80)  # "2025 6월 평가원", "자체 제작"
    no: Optional[int] = Field(default=None, ge=1, le=200)
    form: Literal["choice", "short", "essay"] = "choice"
    choices: int = Field(default=5, ge=2, le=10)
    points: int = Field(default=0, ge=0, le=100)
    answer: str = Field(default="", max_length=60)
    answer_status: Literal["verified", "unverified"] = "verified"
    unit: str = Field(default="", max_length=60)
    area: str = Field(default="", max_length=30)  # 공통 / 미적분 / 확통 / 기하 …
    difficulty: int = Field(default=3, ge=1, le=5)
    tags: List[str] = []
    file_id: Optional[UUID] = None  # question image or PDF
    page: Optional[int] = Field(default=None, ge=1)  # page in the PDF
    solution_file_id: Optional[UUID] = None
    rights: Literal["internal", "own", "licensed"] = "own"  # internal = 평가원·교육청 등 원본, 채널 밖 공유 금지
    text: str = Field(default="", max_length=4000)  # optional plain text of the question
    note: str = Field(default="", max_length=1000)


def _file_check(ctx: ToolContext, fid: Optional[Any]) -> None:
    if not fid:
        return
    f = ctx.db.get(StoredFile, UUID(str(fid)))
    if f is None or f.workspace_id != ctx.workspace_id or f.deleted_at is not None:
        raise ToolError("첨부 파일을 찾을 수 없어요.", code="not_found", status=404)


def _item_on_create(ctx: ToolContext, r: Record) -> None:
    _file_check(ctx, r.data.get("file_id"))
    _file_check(ctx, r.data.get("solution_file_id"))


_bank = crud("bank", "item", "문항", ItemData, subject_field=None, write_roles=STAFF_ASSIST, read_roles=STAFF_ASSIST,
             sort_key=lambda x: (x.get("source", ""), x.get("no") or 0), on_create=_item_on_create,
             on_update=_item_on_create)


class SearchIn(BaseModel):
    q: str = ""
    unit: str = ""
    area: str = ""
    source: str = ""
    tags: List[str] = []
    difficulty: Optional[int] = None
    limit: int = Field(default=200, ge=1, le=2000)


@tool("bank.search", "문항 찾기", "Filter items by text/unit/area/source/tags/difficulty.", SearchIn, "read", STAFF_ASSIST)
def bank_search(ctx: ToolContext, d: SearchIn) -> ToolResult:
    out = []
    for r in R.listing(ctx, "bank", "item", limit=20000):
        x = r.data
        hay = " ".join([x.get("source", ""), x.get("unit", ""), x.get("text", ""), " ".join(x.get("tags") or []), x.get("note", "")])
        if d.q and d.q not in hay:
            continue
        if d.unit and d.unit not in x.get("unit", ""):
            continue
        if d.area and d.area != x.get("area"):
            continue
        if d.source and d.source not in x.get("source", ""):
            continue
        if d.tags and not set(d.tags) <= set(x.get("tags") or []):
            continue
        if d.difficulty and x.get("difficulty") != d.difficulty:
            continue
        out.append(R.out(r))
        if len(out) >= d.limit:
            break
    out.sort(key=lambda x: (x.get("source", ""), x.get("no") or 0))
    return ToolResult({"items": out, "count": len(out)})


@tool("bank.stats", "문제은행 현황", "Counts by unit and how many answers still need checking.", NoProps, "read", STAFF_ASSIST)
def bank_stats(ctx: ToolContext, _: NoProps) -> ToolResult:
    rows = R.listing(ctx, "bank", "item", limit=50000)
    units: Dict[str, int] = {}
    for r in rows:
        u = r.data.get("unit") or "단원 없음"
        units[u] = units.get(u, 0) + 1
    return ToolResult({"total": len(rows), "unverified": sum(1 for r in rows if r.data.get("answer_status") == "unverified"),
                       "units": sorted(({"unit": k, "count": v} for k, v in units.items()), key=lambda x: -x["count"])})


class StatsProps(BaseModel):
    title: str = "문제은행"


bank = registry.register(Module(
    id="bank", version="1.0.0", title="문제은행", description="개인 문제은행: 원본 이미지·PDF + 번호·배점·정답·단원",
    tools=list(_bank.values()) + [bank_search, bank_stats],
    blocks=[BlockDef("bank.stats", "문제은행 현황", frozenset({"teacher"}), StatsProps, "bank.stats")],
    events=events_for("bank", "item"),
))


# ================================================================ paper


class PaperData(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    item_ids: List[UUID] = Field(min_length=1, max_length=100)
    layout: Literal["one", "two"] = "two"
    file_id: Optional[UUID] = None
    note: str = Field(default="", max_length=500)


def paper_items(ctx: ToolContext, paper: Record) -> List[Dict[str, Any]]:
    items = []
    for iid in paper.data.get("item_ids", []):
        r = ctx.db.get(Record, UUID(str(iid)))
        if r is None or r.workspace_id != ctx.workspace_id or r.module_id != "bank":
            raise ToolError("학습지에 없는 문항이 들어 있어요.", code="not_found", status=404)
        items.append(R.out(r))
    return items


def _paper_on_create(ctx: ToolContext, r: Record) -> None:
    paper_items(ctx, r)


_paper = crud("paper", "paper", "학습지", PaperData, subject_field=None, write_roles=STAFF_ASSIST, read_roles=STAFF_ASSIST,
              on_create=_paper_on_create)


def render_pdf(ctx: ToolContext, title: str, items: List[Dict[str, Any]], layout: str) -> bytes:
    """A4 worksheet: header, then each item's original image/PDF page (kept as is) with its number."""
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfgen import canvas

    try:
        pdfmetrics.getFont("HYGothic-Medium")
    except KeyError:
        pdfmetrics.registerFont(UnicodeCIDFont("HYGothic-Medium"))
    W, H = A4
    margin, gap = 36, 18
    cols = 2 if layout == "two" else 1
    col_w = (W - 2 * margin - gap * (cols - 1)) / cols
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    c.setTitle(title)

    def header(page_no: int) -> float:
        c.setFont("HYGothic-Medium", 15 if page_no == 1 else 10)
        c.drawString(margin, H - margin - 8, title if page_no == 1 else f"{title} ({page_no})")
        c.setFont("HYGothic-Medium", 9)
        c.drawRightString(W - margin, H - margin - 8, "이름 ____________")
        c.setLineWidth(0.6)
        c.line(margin, H - margin - 16, W - margin, H - margin - 16)
        if cols == 2:
            c.setLineWidth(0.3)
            c.line(W / 2, H - margin - 24, W / 2, margin)
        return H - margin - 30

    from pypdf import PdfReader

    page_no, col = 1, 0
    top = header(page_no)
    y = top
    slots = []  # PDF questions: (page_no, x, y_bottom, w, h, source page) merged in as vectors after layout
    for no, it in enumerate(items, 1):
        img = None
        src = None
        if it.get("file_id"):
            f = ctx.db.get(StoredFile, UUID(it["file_id"]))
            if f is not None and f.mime.startswith("image/"):
                img = ImageReader(io.BytesIO(storage().get(f.key)))
            elif f is not None and f.mime == "application/pdf":
                try:
                    rd = PdfReader(io.BytesIO(storage().get(f.key)))
                    src = rd.pages[min(max((it.get("page") or 1) - 1, 0), len(rd.pages) - 1)]
                except Exception:
                    import logging

                    logging.getLogger("studio.paper").exception("PDF 문항을 읽지 못했어요")
                    src = None
        if img is not None:
            iw, ih = img.getSize()
            w = col_w - 18
            h = ih * w / iw
            h = min(h, top - margin - 30)
        elif src is not None:
            sw, sh = float(src.mediabox.width), float(src.mediabox.height)
            w = col_w - 18
            h = min(sh * w / sw, top - margin - 30)
        else:
            w, h = col_w - 18, 60
        need = h + 26
        if y - need < margin and y < top:  # a fresh column always takes the item
            col += 1
            if col >= cols:
                c.showPage()
                page_no += 1
                col = 0
                top = header(page_no)
            y = top
        x = margin + col * (col_w + gap)
        c.setFont("HYGothic-Medium", 11)
        c.drawString(x, y - 12, f"{no}.")
        pts = it.get("points")
        if pts:
            c.setFont("HYGothic-Medium", 8)
            c.drawRightString(x + col_w, y - 12, f"[{pts}점]")
        if img is not None:
            c.drawImage(img, x + 18, y - 16 - h, width=w, height=h, preserveAspectRatio=True, anchor="nw")
        elif src is not None:
            slots.append((page_no, x + 18, y - 16 - h, w, h, src))
        else:
            c.setFont("HYGothic-Medium", 10)
            text = (it.get("text") or f"{it.get('source', '')} {it.get('no') or ''}번 (원본 파일 참고)").strip()
            t = c.beginText(x + 18, y - 28)
            for line in [text[i:i + 34] for i in range(0, min(len(text), 340), 34)]:
                t.textLine(line)
            c.drawText(t)
        y -= need + 8
    c.showPage()
    c.save()
    if not slots:
        return buf.getvalue()
    from pypdf import PdfWriter, Transformation

    out = PdfWriter(clone_from=PdfReader(io.BytesIO(buf.getvalue())))
    for pno, x, yb, w, h, src in slots:
        sw, sh = float(src.mediabox.width), float(src.mediabox.height)
        k = min(w / sw, h / sh)
        tf = Transformation().translate(-float(src.mediabox.left), -float(src.mediabox.bottom)).scale(k, k).translate(x, yb + h - sh * k)
        out.pages[pno - 1].merge_transformed_page(src, tf)
    o = io.BytesIO()
    out.write(o)
    return o.getvalue()


@tool("paper.render", "학습지 PDF 만들기", "Render the worksheet PDF from the items' original files and attach it.", IdIn,
      "reversible", STAFF_ASSIST)
def paper_render(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = R.get(ctx, "paper", "paper", d.id)
    items = paper_items(ctx, r)
    pdf = render_pdf(ctx, r.data["title"], items, r.data.get("layout", "two"))
    f = save(ctx.db, ctx.workspace_id, f"{r.data['title']}.pdf", pdf, "application/pdf", ctx.actor_id, audience="members")
    before = R.update(ctx, r, {**r.data, "file_id": str(f.id)})
    from pypdf import PdfReader

    pages = len(PdfReader(io.BytesIO(pdf)).pages)
    return ToolResult({**R.out(r), "pages": pages}, f"'{r.data['title']}' PDF {pages}쪽을 만들어요.", _undo_restore(r, before))


def _verify_render(ctx: ToolContext, d: IdIn, res: ToolResult) -> Optional[str]:
    f = ctx.db.get(StoredFile, UUID(res.output["file_id"]))
    data = storage().get(f.key) if f else b""
    return None if data[:4] == b"%PDF" and res.output.get("pages", 0) >= 1 else "PDF가 만들어지지 않았어요"


paper_render.verify = _verify_render

paper = registry.register(Module(
    id="paper", version="1.0.0", title="학습지", description="문제은행 문항으로 학습지 PDF 만들기 (1단·2단)",
    depends_on=["bank"], tools=list(_paper.values()) + [paper_render], events=events_for("paper", "paper"),
))


# ================================================================ grade + solve


class AssignmentData(BaseModel):
    paper_id: UUID
    student_id: UUID
    title: str = Field(default="", max_length=80)
    due: Optional[date] = None
    status: Literal["assigned", "submitted", "graded"] = "assigned"
    answers: Dict[str, str] = {}
    overrides: Dict[str, Dict[str, Any]] = {}
    result: Optional[Dict[str, Any]] = None
    submitted_at: Optional[str] = None
    feedback: str = Field(default="", max_length=2000)


def _assignment(ctx: ToolContext, aid: UUID) -> Record:
    r = R.get(ctx, "solve", "assignment", aid)
    require(can_see(ctx, r), "과제")
    return r


def _grade(ctx: ToolContext, r: Record) -> Dict[str, Any]:
    paper = R.get(ctx, "paper", "paper", UUID(r.data["paper_id"]), include_deleted=True)
    return grade_marks(paper_items(ctx, paper), r.data.get("answers") or {}, r.data.get("overrides") or {})


class AssignIn(BaseModel):
    paper_id: UUID
    student_ids: List[UUID] = Field(min_length=1, max_length=200)
    due: Optional[date] = None


@tool("solve.assign", "학습지 내주기", "Give a worksheet to students (one assignment each).", AssignIn, "reversible", STAFF_ASSIST)
def solve_assign(ctx: ToolContext, d: AssignIn) -> ToolResult:
    paper = R.get(ctx, "paper", "paper", d.paper_id)
    paper_items(ctx, paper)
    made = []
    for sid in d.student_ids:
        subject_check(ctx, sid)
        data = validate(AssignmentData, {"paper_id": str(paper.id), "student_id": str(sid), "title": paper.data["title"],
                                         "due": d.due.isoformat() if d.due else None})
        r = R.create(ctx, "solve", "assignment", data, subject_id=sid)
        made.append(r)
        ctx.emit("solve.assigned", id=str(r.id), subject_id=str(sid), paper_id=str(paper.id))
    return ToolResult({"assignments": [R.out(r) for r in made]}, f"{eul(repr_q(paper.data['title']))} {len(made)}명에게 내줘요.",
                      {"tool": "solve.unassign", "input": {"ids": [str(r.id) for r in made]}})


class IdsIn(BaseModel):
    ids: List[UUID] = Field(min_length=1, max_length=200)


@tool("solve.unassign", "내준 학습지 거두기", "Delete assignments (restorable).", IdsIn, "reversible", STAFF_ASSIST)
def solve_unassign(ctx: ToolContext, d: IdsIn) -> ToolResult:
    befores = []
    for i in d.ids:
        r = R.get(ctx, "solve", "assignment", i)
        befores.append({"record_id": str(r.id), "version": R.delete(ctx, r)})
    return ToolResult({"ids": [str(i) for i in d.ids]}, f"과제 {len(d.ids)}개를 거둬요.",
                      {"tool": "core.record_restore_many", "input": {"items": befores}})


class ListMineIn(BaseModel):
    student_id: Optional[UUID] = None
    status: Optional[Literal["assigned", "submitted", "graded"]] = None


def _summary(r: Record) -> Dict[str, Any]:
    o = R.out(r)
    res = o.get("result") or {}
    o.pop("answers", None)
    o.pop("overrides", None)
    o["score"] = res.get("score")
    o["total"] = res.get("total")
    o["wrong_count"] = len(res.get("wrong") or [])
    o.pop("result", None)
    return o


@tool("solve.list", "과제 목록", "Assignments visible to the caller (students: their own).", ListMineIn, "read", ALL)
def solve_list(ctx: ToolContext, d: ListMineIn) -> ToolResult:
    rows = [r for r in R.listing(ctx, "solve", "assignment", subject_id=d.student_id, limit=5000) if can_see(ctx, r)]
    if d.status:
        rows = [r for r in rows if r.data.get("status") == d.status]
    rows.sort(key=lambda r: (r.data.get("status") != "assigned", r.data.get("due") or "9999", -r.created_at.timestamp()))
    return ToolResult({"items": [_summary(r) for r in rows]})


@tool("solve.get", "과제 풀기 화면", "Items of an assignment. Answers/solutions are hidden until graded.", IdIn, "read", ALL)
def solve_get(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = _assignment(ctx, d.id)
    paper = R.get(ctx, "paper", "paper", UUID(r.data["paper_id"]), include_deleted=True)
    graded = r.data.get("status") == "graded"
    staff = ctx.role in STAFF_ROLES
    items = []
    for no, it in enumerate(paper_items(ctx, paper), 1):
        x = {"no": no, "id": it["id"], "form": it.get("form"), "choices": it.get("choices", 5), "points": it.get("points"),
             "file_id": it.get("file_id"), "page": it.get("page"), "text": it.get("text", ""), "unit": it.get("unit", "")}
        if graded or staff:
            x["answer"] = it.get("answer")
            x["solution_file_id"] = it.get("solution_file_id")
        items.append(x)
    o = R.out(r)
    if not staff:
        o.pop("overrides", None)
    return ToolResult({"assignment": o, "items": items, "paper_file_id": paper.data.get("file_id")})


class SubmitIn(BaseModel):
    id: UUID
    answers: Dict[str, str] = {}
    final: bool = True  # False = save draft


def _fix_after_grade(ctx: ToolContext, r: Record, res: Dict[str, Any]) -> None:
    from .core import installed_modules

    inst = installed_modules(ctx).get("fix")
    if inst is None or not FixSettings.model_validate(inst.settings).auto_schedule or not res["wrong"]:
        return
    schedule_reviews(ctx, UUID(r.data["student_id"]), res["wrong"], str(r.id))


@tool("solve.submit", "답 제출", "Student submits answers (or saves a draft); auto-graded on final submit.", SubmitIn,
      "reversible", STAFF_ASSIST | STU)
def solve_submit(ctx: ToolContext, d: SubmitIn) -> ToolResult:
    r = _assignment(ctx, d.id)
    if ctx.role == "student" and r.subject_id not in my_student_ids(ctx):
        raise ToolError("본인 과제만 제출할 수 있어요.", code="forbidden", status=403)
    if r.data.get("status") == "graded" and ctx.role == "student":
        raise ToolError("이미 채점된 과제예요.", code="graded", status=409)
    data = {**r.data, "answers": {k: str(v)[:60] for k, v in d.answers.items()}}
    summary = "답을 임시 저장해요."
    res = None
    if d.final:
        res = _grade(ctx, Record(data=data, workspace_id=r.workspace_id))  # grade with the new answers
        data.update({"result": res, "submitted_at": now_utc().isoformat(),
                     "status": "graded" if not res["pending"] else "submitted"})
        summary = f"제출했어요. {res['correct_count']}/{res['graded_count']} 맞음" + (f", {res['score']}점" if res["score"] is not None else "")
    before = R.update(ctx, r, validate(AssignmentData, data))
    if res is not None:
        ctx.emit("solve.submitted", id=str(r.id), subject_id=str(r.subject_id))
        if data["status"] == "graded":
            ctx.emit("grade.graded", id=str(r.id), subject_id=str(r.subject_id), score=res["score"], wrong=res["wrong"])
            _fix_after_grade(ctx, r, res)
    return ToolResult(R.out(r), summary, _undo_restore(r, before))


def _verify_submit(ctx: ToolContext, d: SubmitIn, res: ToolResult) -> Optional[str]:
    r = ctx.db.get(Record, d.id)
    if d.final and r.data.get("status") not in ("graded", "submitted"):
        return "제출 상태가 저장되지 않았어요"
    if d.final and r.data.get("result") and r.data["result"]["graded_count"] + len(r.data["result"]["pending"]) != len(r.data["result"]["marks"]):
        return "채점 결과 개수가 맞지 않아요"
    return None


solve_submit.verify = _verify_submit


class MarkIn(BaseModel):
    id: UUID
    item_id: str
    correct: bool
    points: Optional[int] = Field(default=None, ge=0, le=100)
    feedback: Optional[str] = Field(default=None, max_length=2000)


@tool("grade.mark", "직접 채점", "Teacher marks one item right/wrong (essays, unverified answers, corrections) and re-grades.",
      MarkIn, "reversible", STAFF_ASSIST)
def grade_mark(ctx: ToolContext, d: MarkIn) -> ToolResult:
    r = _assignment(ctx, d.id)
    ov = dict(r.data.get("overrides") or {})
    ov[d.item_id] = {"correct": d.correct, **({"points": d.points} if d.points is not None else {})}
    data = {**r.data, "overrides": ov}
    if d.feedback is not None:
        data["feedback"] = d.feedback
    if r.data.get("submitted_at"):
        res = _grade(ctx, Record(data=data, workspace_id=r.workspace_id))
        data["result"] = res
        data["status"] = "graded" if not res["pending"] else "submitted"
    before = R.update(ctx, r, validate(AssignmentData, data))
    if data.get("status") == "graded":
        ctx.emit("grade.graded", id=str(r.id), subject_id=str(r.subject_id), score=data["result"]["score"], wrong=data["result"]["wrong"])
        if r.data.get("status") != "graded" or d.correct is False:
            _fix_after_grade(ctx, r, data["result"])
    return ToolResult(R.out(r), ("○ " if d.correct else "✗ ") + "채점했어요.", _undo_restore(r, before))


@tool("grade.regrade", "다시 채점", "Re-grade an assignment after the answer key changed.", IdIn, "reversible", STAFF_ASSIST)
def grade_regrade(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = _assignment(ctx, d.id)
    if not r.data.get("submitted_at"):
        raise ToolError("아직 제출하지 않은 과제예요.", code="not_submitted")
    res = _grade(ctx, r)
    before = R.update(ctx, r, {**r.data, "result": res, "status": "graded" if not res["pending"] else "submitted"})
    return ToolResult(R.out(r), "다시 채점했어요.", _undo_restore(r, before))


class TodoProps(BaseModel):
    title: str = "풀 과제"


class RecentProps(BaseModel):
    title: str = "최근 제출"


grade = registry.register(Module(
    id="grade", version="1.0.0", title="채점", description="자동 채점(정답 확인된 객관식·단답), 직접 채점, 재채점",
    depends_on=["paper"], tools=[grade_mark, grade_regrade], events=["grade.graded"],
))



solve = registry.register(Module(
    id="solve", version="1.0.0", title="웹 풀이", description="학습지를 학생에게 내주고 웹에서 답을 입력·제출",
    depends_on=["students", "paper", "grade"],
    tools=[solve_assign, solve_unassign, solve_list, solve_get, solve_submit],
    blocks=[BlockDef("solve.todo", "풀 과제", frozenset({"student", "parent"}), TodoProps, "solve.list"),
            BlockDef("solve.recent", "최근 제출", frozenset({"teacher"}), RecentProps, "solve.list")],
    events=["solve.assigned", "solve.submitted"],
))


# ================================================================ fix (FIX/PATCH)


class FixSettings(BaseModel):
    review_days: List[int] = Field(default=[1, 3, 7], min_length=1, max_length=6)
    auto_schedule: bool = True  # wrong answers are scheduled for review as soon as they are graded


class ReviewData(BaseModel):
    student_id: UUID
    item_id: UUID
    from_assignment: Optional[str] = None
    step: int = 0
    due: date
    status: Literal["due", "passed", "cancelled"] = "due"
    history: List[Dict[str, Any]] = []


def _fix_settings(ctx: ToolContext) -> FixSettings:
    from .core import installed_modules

    row = installed_modules(ctx).get("fix")
    return FixSettings.model_validate(row.settings if row else {})


def schedule_reviews(ctx: ToolContext, student_id: UUID, item_ids: List[str], from_assignment: Optional[str]) -> List[Record]:
    days = _fix_settings(ctx).review_days
    today = datetime.now(KST).date()
    open_ = {(r.data["item_id"]) for r in R.listing(ctx, "fix", "review", subject_id=student_id, limit=20000) if r.data.get("status") == "due"}
    made = []
    for iid in item_ids:
        if str(iid) in open_:
            continue  # already in the review queue
        data = validate(ReviewData, {"student_id": str(student_id), "item_id": str(iid), "from_assignment": from_assignment,
                                     "due": (today + timedelta(days=days[0])).isoformat()})
        made.append(R.create(ctx, "fix", "review", data, subject_id=student_id))
    if made:
        ctx.emit("fix.scheduled", subject_id=str(student_id), count=len(made))
    return made


class ScheduleIn(BaseModel):
    assignment_id: UUID


@tool("fix.schedule", "오답 복습 예약", "Schedule review (FIX) for the wrong items of a graded assignment.", ScheduleIn,
      "reversible", STAFF_ASSIST)
def fix_schedule(ctx: ToolContext, d: ScheduleIn) -> ToolResult:
    a = _assignment(ctx, d.assignment_id)
    wrong = (a.data.get("result") or {}).get("wrong") or []
    if not wrong:
        raise ToolError("틀린 문항이 없어요.", code="no_change")
    made = schedule_reviews(ctx, a.subject_id, wrong, str(a.id))
    return ToolResult({"reviews": [R.out(r) for r in made]}, f"오답 {len(made)}문항 복습을 예약해요.",
                      {"tool": "fix.cancel", "input": {"ids": [str(r.id) for r in made]}} if made else None)


@tool("fix.cancel", "복습 취소", "Cancel scheduled reviews.", IdsIn, "reversible", STAFF_ASSIST)
def fix_cancel(ctx: ToolContext, d: IdsIn) -> ToolResult:
    befores = []
    for i in d.ids:
        r = R.get(ctx, "fix", "review", i)
        befores.append({"record_id": str(r.id), "version": R.update(ctx, r, {**r.data, "status": "cancelled"})})
    return ToolResult({"ids": [str(i) for i in d.ids]}, f"복습 {len(d.ids)}개를 취소해요.",
                      {"tool": "core.record_restore_many", "input": {"items": befores}})


class DueIn(BaseModel):
    student_id: Optional[UUID] = None
    until: Optional[date] = None


@tool("fix.due", "오늘 복습", "Reviews due by a date (default today), with the item.", DueIn, "read", ALL)
def fix_due(ctx: ToolContext, d: DueIn) -> ToolResult:
    until = (d.until or datetime.now(KST).date()).isoformat()
    out = []
    for r in R.listing(ctx, "fix", "review", subject_id=d.student_id, limit=20000):
        if r.data.get("status") != "due" or r.data["due"] > until or not can_see(ctx, r):
            continue
        it = ctx.db.get(Record, UUID(r.data["item_id"]))
        o = R.out(r)
        if it is not None:
            o["item"] = {"id": str(it.id), "source": it.data.get("source"), "no": it.data.get("no"), "unit": it.data.get("unit"),
                         "file_id": it.data.get("file_id"), "form": it.data.get("form"), "choices": it.data.get("choices", 5)}
        out.append(o)
    out.sort(key=lambda x: x["due"])
    return ToolResult({"items": out, "count": len(out)})


class ResultIn(BaseModel):
    id: UUID
    passed: Optional[bool] = None  # staff/self-report; or give an answer to auto-check
    answer: Optional[str] = None


@tool("fix.result", "복습 결과", "Record a review: pass moves to the next interval (or finishes), fail starts over.",
      ResultIn, "reversible", STAFF_ASSIST | STU)
def fix_result(ctx: ToolContext, d: ResultIn) -> ToolResult:
    r = R.get(ctx, "fix", "review", d.id)
    require(can_see(ctx, r), "복습")
    if r.data.get("status") != "due":
        raise ToolError("이미 끝난 복습이에요.", code="done", status=409)
    passed = d.passed
    if d.answer is not None:
        it = ctx.db.get(Record, UUID(r.data["item_id"]))
        if it is None or not gradable(it.data):
            raise ToolError("이 문항은 자동 확인이 안 돼요. 맞음/틀림으로 알려 주세요.", code="not_gradable")
        passed = norm_answer(d.answer) == norm_answer(it.data.get("answer"))
    if passed is None:
        raise ToolError("결과(passed) 또는 답(answer)이 필요해요.", code="bad_input", status=422)
    days = _fix_settings(ctx).review_days
    step = r.data.get("step", 0)
    hist = list(r.data.get("history") or []) + [{"at": now_utc().isoformat(), "step": step, "passed": passed}]
    today = datetime.now(KST).date()
    if passed and step + 1 >= len(days):
        data = {**r.data, "status": "passed", "history": hist}
        msg = "○ 복습을 모두 끝냈어요."
    elif passed:
        data = {**r.data, "step": step + 1, "due": (today + timedelta(days=days[step + 1] - days[step])).isoformat(), "history": hist}
        msg = f"○ 다음 복습은 {days[step + 1] - days[step]}일 뒤예요."
    else:
        data = {**r.data, "step": 0, "due": (today + timedelta(days=days[0])).isoformat(), "history": hist}
        msg = f"✗ {days[0]}일 뒤에 다시 풀어요."
    before = R.update(ctx, r, validate(ReviewData, data))
    ctx.emit("fix.reviewed", id=str(r.id), subject_id=str(r.subject_id), passed=passed)
    return ToolResult({**R.out(r), "passed": passed}, msg, _undo_restore(r, before))


class PatchIn(BaseModel):
    student_id: UUID
    title: str = Field(default="", max_length=80)
    until: Optional[date] = None
    max_items: int = Field(default=20, ge=1, le=60)
    due: Optional[date] = None


@tool("fix.make_paper", "복습 학습지(PATCH) 만들기", "Collect a student's due review items into a worksheet and assign it.",
      PatchIn, "reversible", STAFF_ASSIST)
def fix_make_paper(ctx: ToolContext, d: PatchIn) -> ToolResult:
    due = fix_due.run(ctx, DueIn(student_id=d.student_id, until=d.until)).output["items"][: d.max_items]
    if not due:
        raise ToolError("복습할 문항이 없어요.", code="no_change")
    st = R.get(ctx, "students", "student", d.student_id)
    title = d.title or f"{st.data['name']} PATCH {datetime.now(KST):%m/%d}"
    p = R.create(ctx, "paper", "paper", validate(PaperData, {"title": title, "item_ids": [x["item_id"] for x in due], "layout": "two"}))
    a = solve_assign.run(ctx, AssignIn(paper_id=p.id, student_ids=[d.student_id], due=d.due)).output["assignments"][0]
    return ToolResult({"paper": R.out(p), "assignment": a, "count": len(due)}, f"'{title}' {len(due)}문항을 만들어 내줘요.",
                      {"tool": "fix.unmake_paper", "input": {"paper_id": str(p.id), "assignment_id": a["id"]}})


class UnmakeIn(BaseModel):
    paper_id: UUID
    assignment_id: UUID


@tool("fix.unmake_paper", "복습 학습지 취소", "Undo of fix.make_paper.", UnmakeIn, "reversible", STAFF_ASSIST, flow=False)
def fix_unmake_paper(ctx: ToolContext, d: UnmakeIn) -> ToolResult:
    a = R.get(ctx, "solve", "assignment", d.assignment_id)
    p = R.get(ctx, "paper", "paper", d.paper_id)
    items = [{"record_id": str(a.id), "version": R.delete(ctx, a)}, {"record_id": str(p.id), "version": R.delete(ctx, p)}]
    return ToolResult({"ok": True}, "복습 학습지를 거둬요.", {"tool": "core.record_restore_many", "input": {"items": items}})


class FixProps(BaseModel):
    title: str = "오늘 복습"


fix = registry.register(Module(
    id="fix", version="1.0.0", title="오답 복습 (FIX/PATCH)", description="틀린 문항을 1·3·7일 간격으로 다시 풀게 하고, 모아서 학습지로",
    depends_on=["solve"], settings=FixSettings,
    tools=[fix_schedule, fix_cancel, fix_due, fix_result, fix_make_paper, fix_unmake_paper],
    blocks=[BlockDef("fix.today", "오늘 복습", frozenset({"student", "teacher", "parent"}), FixProps, "fix.due")],
    events=["fix.scheduled", "fix.reviewed"],
))


# ================================================================ report


class ReportData(BaseModel):
    student_id: UUID
    start: date
    end: date
    stats: Dict[str, Any] = {}
    comment: str = Field(default="", max_length=4000)  # 림쌤의 총평
    share_token: Optional[str] = None
    published_at: Optional[str] = None


def build_stats(ctx: ToolContext, sid: UUID, start: date, end: date) -> Dict[str, Any]:
    s_dt = datetime.combine(start, datetime.min.time(), KST)
    e_dt = datetime.combine(end + timedelta(days=1), datetime.min.time(), KST)
    from .core import installed_modules

    inst = set(installed_modules(ctx))
    out: Dict[str, Any] = {}
    if "calendar" in inst:
        evs = [r.data for r in R.listing(ctx, "calendar", "event", subject_id=sid, limit=5000)
               if s_dt <= datetime.fromisoformat(r.data["starts_at"]) < e_dt]
        out["lessons"] = sorted(({"title": e["title"], "at": e["starts_at"], "note": e.get("note", "")}
                                 for e in evs if e.get("kind") == "lesson"), key=lambda x: x["at"])
        out["exams"] = sorted(({"title": e["title"], "at": e["starts_at"]} for e in evs if e.get("kind") == "exam"), key=lambda x: x["at"])
    if "checklist" in inst:
        lists = [r.data for r in R.listing(ctx, "checklist", "list", subject_id=sid, limit=5000)]
        items = [i for l in lists for i in l.get("items", [])
                 if not l.get("due") or start.isoformat() <= l["due"] <= end.isoformat()]
        out["homework"] = {"done": sum(1 for i in items if i.get("done")), "total": len(items)}
    if "timer" in inst:
        secs = sum(r.data.get("seconds", 0) for r in R.listing(ctx, "timer", "session", subject_id=sid, limit=20000)
                   if r.data.get("ended_at") and s_dt <= datetime.fromisoformat(r.data["started_at"]) < e_dt)
        out["study_minutes"] = secs // 60
    if "solve" in inst:
        rows = [r for r in R.listing(ctx, "solve", "assignment", subject_id=sid, limit=5000)
                if r.data.get("submitted_at") and s_dt <= datetime.fromisoformat(r.data["submitted_at"]) < e_dt]
        units: Dict[str, List[int]] = {}
        tests = []
        for r in rows:
            res = r.data.get("result") or {}
            tests.append({"title": r.data.get("title"), "score": res.get("score"), "total": res.get("total"),
                          "correct": res.get("correct_count"), "graded": res.get("graded_count")})
            for m in res.get("marks", []):
                if m.get("correct") is None:
                    continue
                u = m.get("unit") or "기타"
                units.setdefault(u, [0, 0])
                units[u][1] += 1
                units[u][0] += 1 if m["correct"] else 0
        out["worksheets"] = tests
        out["units"] = sorted(({"unit": u, "correct": c, "total": t, "rate": round(100 * c / t)} for u, (c, t) in units.items()),
                              key=lambda x: x["rate"])
    if "fix" in inst:
        revs = [r.data for r in R.listing(ctx, "fix", "review", subject_id=sid, limit=20000)]
        done = [h for r in revs for h in r.get("history", []) if start.isoformat() <= h["at"][:10] <= end.isoformat()]
        out["reviews"] = {"done": len(done), "passed": sum(1 for h in done if h["passed"]),
                          "waiting": sum(1 for r in revs if r.get("status") == "due")}
    return out


class BuildIn(BaseModel):
    student_id: UUID
    start: date
    end: date
    comment: str = Field(default="", max_length=4000)


@tool("report.build", "리포트 만들기", "Build a period report from real data (lessons, homework, study time, worksheets, units, reviews).",
      BuildIn, "reversible", STAFF_ASSIST)
def report_build(ctx: ToolContext, d: BuildIn) -> ToolResult:
    if d.end < d.start:
        raise ToolError("기간이 거꾸로예요.", code="bad_input", status=422)
    subject_check(ctx, d.student_id)
    stats = build_stats(ctx, d.student_id, d.start, d.end)
    r = R.create(ctx, "report", "report", validate(ReportData, {"student_id": str(d.student_id), "start": d.start.isoformat(),
                                                                 "end": d.end.isoformat(), "stats": stats, "comment": d.comment}),
                 subject_id=d.student_id)
    ctx.emit("report.built", id=str(r.id), subject_id=str(d.student_id))
    return ToolResult(R.out(r), f"{d.start:%m/%d}~{d.end:%m/%d} 리포트를 만들어요.", {"tool": "report.report_delete", "input": {"id": str(r.id)}})


class CommentIn(BaseModel):
    id: UUID
    comment: str = Field(max_length=4000)


@tool("report.comment", "총평 쓰기", "Write the teacher's comment on a report.", CommentIn, "reversible", STAFF_ASSIST)
def report_comment(ctx: ToolContext, d: CommentIn) -> ToolResult:
    r = R.get(ctx, "report", "report", d.id)
    before = R.update(ctx, r, {**r.data, "comment": d.comment})
    return ToolResult(R.out(r), "총평을 저장해요.", _undo_restore(r, before))


@tool("report.publish", "리포트 공유", "Make a share link for parents/students (irreversible: people may have seen it).", IdIn,
      "irreversible", STAFF, flow=True)
def report_publish(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = R.get(ctx, "report", "report", d.id)
    token = r.data.get("share_token") or secrets.token_urlsafe(18)
    before = R.update(ctx, r, {**r.data, "share_token": token, "published_at": now_utc().isoformat()})
    ctx.emit("report.published", id=str(r.id), subject_id=str(r.subject_id))
    return ToolResult(R.out(r), "리포트 링크를 만들어요.", {"tool": "report.unpublish", "input": {"id": str(r.id)}})


@tool("report.unpublish", "공유 끄기", "Turn the share link off.", IdIn, "reversible", STAFF)
def report_unpublish(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = R.get(ctx, "report", "report", d.id)
    before = R.update(ctx, r, {**r.data, "share_token": None, "published_at": None})
    return ToolResult(R.out(r), "공유 링크를 꺼요.", _undo_restore(r, before))


_rep = crud("report", "report", "리포트", ReportData, read_roles=ALL, write_roles=STAFF_ASSIST)


def _report_visible(ctx: ToolContext, r: Record) -> bool:
    return ctx.role in STAFF_ROLES or (can_see(ctx, r) and bool(r.data.get("published_at")))


_rep_list, _rep_get = _rep["list"].run, _rep["get"].run


def _rl(ctx, d):
    res = _rep_list(ctx, d)
    if ctx.role not in STAFF_ROLES:
        res.output["items"] = [i for i in res.output["items"] if i.get("published_at")]
    return res


def _rg(ctx, d):
    r = R.get(ctx, "report", "report", d.id)
    require(_report_visible(ctx, r), "리포트")
    return _rep_get(ctx, d)


_rep["list"].run, _rep["get"].run = _rl, _rg


class LatestProps(BaseModel):
    title: str = "최근 리포트"


report = registry.register(Module(
    id="report", version="1.0.0", title="리포트", description="기간 리포트(수업·과제·공부 시간·학습지·단원·복습) + 총평 + 학부모 링크",
    depends_on=["students"],
    tools=[_rep["create"], _rep["delete"], _rep["list"], _rep["get"],
           report_build, report_comment, report_publish, report_unpublish],
    blocks=[BlockDef("report.latest", "최근 리포트", frozenset({"student", "parent", "teacher"}), LatestProps, "report.report_list")],
    events=events_for("report", "report") + ["report.built", "report.published"],
))


# ================================================================ helpers for the file router


def student_can_read_file(ctx: ToolContext, file_id: UUID) -> bool:
    """A student may open a question/worksheet file only if it belongs to one of their assignments or reviews."""
    fid = str(file_id)
    for a in R.listing(ctx, "solve", "assignment", limit=5000):
        if not can_see(ctx, a):
            continue
        p = ctx.db.get(Record, UUID(a.data["paper_id"]))
        if p is None:
            continue
        if p.data.get("file_id") == fid:
            return True
        for iid in p.data.get("item_ids", []):
            it = ctx.db.get(Record, UUID(str(iid)))
            if it is not None and (it.data.get("file_id") == fid or
                                   (a.data.get("status") == "graded" and it.data.get("solution_file_id") == fid)):
                return True
    for rv in R.listing(ctx, "fix", "review", limit=20000):
        if can_see(ctx, rv):
            it = ctx.db.get(Record, UUID(rv.data["item_id"]))
            if it is not None and it.data.get("file_id") == fid:
                return True
    return False
