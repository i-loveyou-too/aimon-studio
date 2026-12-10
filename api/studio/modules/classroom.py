"""CLASS: lessons taught on PDF/image materials with pen strokes (판서), a 판서본 PDF, and a student-only 수업 자료실.

Records
- class.lesson  {title, date, student_ids[], file_ids[] (materials), board_file_id, published_at, summary}
- class.ink     {lesson_id, file_id, page, strokes[{c, w, p[[x,y],…]}]}  coordinates are 0..1 of the page, so any
                screen size draws the same strokes. One record per (lesson, file, page); saving replaces the page's strokes
                with an expected version, so two tablets can't silently overwrite each other (409 → reload).

Visibility (D-021): staff see everything. A student sees a lesson only when it is published and they are in it.
Parents never see lessons or boards (AIMON 2.2 rule). There is no private memo in CLASS at all.
"""

from __future__ import annotations

import io
from datetime import date
from typing import Any, Dict, List, Optional
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from ..models import Record, StoredFile, now_utc
from ..storage import save, storage
from . import records as R
from .kit import STAFF_ROLES, IdIn, crud, events_for, my_student_ids, require
from .registry import ALL, STAFF_ASSIST, BlockDef, Module, ToolContext, ToolError, ToolResult, registry, tool

COLORS = {"k": (0.07, 0.07, 0.07), "r": (0.83, 0.23, 0.17), "b": (0.15, 0.35, 0.8), "g": (0.15, 0.55, 0.3), "y": (1.0, 0.89, 0.36)}
MAX_STROKES = 4000
MAX_POINTS = 4000


class LessonData(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    date: str = Field(default_factory=lambda: date.today().isoformat(), pattern=r"^\d{4}-\d{2}-\d{2}$")
    student_ids: List[str] = []
    file_ids: List[str] = Field(default=[], max_length=20)
    board_file_id: Optional[str] = None
    published_at: Optional[str] = None
    summary: str = Field(default="", max_length=2000)  # what was covered — shown to students, never a private memo


class Stroke(BaseModel):
    c: str = "k"  # pen colour key
    w: float = Field(default=0.004, gt=0, le=0.08)  # width as a fraction of page width
    hl: bool = False  # highlighter (wide, translucent)
    p: List[List[float]] = Field(min_length=1, max_length=MAX_POINTS)

    @field_validator("c")
    @classmethod
    def _c(cls, v: str) -> str:
        if v not in COLORS:
            raise ValueError("pen colour")
        return v

    @field_validator("p")
    @classmethod
    def _p(cls, v: List[List[float]]) -> List[List[float]]:
        out = []
        for pt in v:
            if len(pt) != 2:
                raise ValueError("point is [x, y]")
            out.append([round(min(max(float(pt[0]), -0.05), 1.05), 4), round(min(max(float(pt[1]), -0.05), 1.05), 4)])
        return out


def _file_ok(ctx: ToolContext, fid: str) -> StoredFile:
    f = ctx.db.get(StoredFile, UUID(str(fid)))
    if f is None or f.workspace_id != ctx.workspace_id or f.deleted_at is not None:
        raise ToolError("수업 자료 파일을 찾을 수 없어요.", code="not_found", status=404)
    return f


def _lesson_check(ctx: ToolContext, r: Record) -> None:
    for fid in r.data.get("file_ids", []):
        _file_ok(ctx, fid)
    known = {str(s.id) for s in R.listing(ctx, "students", "student", limit=5000)}
    bad = [s for s in r.data.get("student_ids", []) if s not in known]
    if bad:
        raise ToolError("없는 학생이 들어 있어요.", code="not_found", status=404)


_les = crud("class", "lesson", "수업", LessonData, subject_field=None, write_roles=STAFF_ASSIST, read_roles=ALL,
            on_create=_lesson_check, on_update=_lesson_check)


def lesson_visible(ctx: ToolContext, r: Record) -> bool:
    if ctx.role in STAFF_ROLES:
        return True
    if ctx.role != "student" or not r.data.get("published_at"):
        return False
    mine = {str(x) for x in my_student_ids(ctx)}
    return bool(mine & set(r.data.get("student_ids", [])))


def _lesson(ctx: ToolContext, lid: Any) -> Record:
    r = R.get(ctx, "class", "lesson", UUID(str(lid)))
    require(lesson_visible(ctx, r), "수업")
    return r


def _files_out(ctx: ToolContext, ids: List[str]) -> List[Dict[str, Any]]:
    out = []
    for fid in ids:
        f = ctx.db.get(StoredFile, UUID(fid))
        if f is not None and f.deleted_at is None:
            out.append({"id": fid, "name": f.name, "mime": f.mime})
    return out


class LessonListIn(BaseModel):
    month: str = Field(default="", pattern=r"^(\d{4}-\d{2})?$")  # "" = all
    student_id: Optional[UUID] = None
    limit: int = Field(default=200, ge=1, le=1000)


@tool("class.lesson_list", "수업 목록", "Lessons by date (newest first). Students: their published lessons only.", LessonListIn,
      "read", ALL)
def lesson_list(ctx: ToolContext, d: LessonListIn) -> ToolResult:
    rows = [r for r in R.listing(ctx, "class", "lesson", limit=5000) if lesson_visible(ctx, r)]
    if d.month:
        rows = [r for r in rows if r.data.get("date", "").startswith(d.month)]
    if d.student_id:
        rows = [r for r in rows if str(d.student_id) in r.data.get("student_ids", [])]
    rows.sort(key=lambda r: (r.data.get("date", ""), r.created_at), reverse=True)
    inks = {}
    for k in R.listing(ctx, "class", "ink", limit=20000):
        inks[k.data["lesson_id"]] = inks.get(k.data["lesson_id"], 0) + len(k.data.get("strokes", []))
    items = [{**R.out(r), "files": _files_out(ctx, r.data.get("file_ids", [])), "strokes": inks.get(str(r.id), 0)}
             for r in rows[: d.limit]]
    return ToolResult({"items": items})


@tool("class.lesson_get", "수업 보기", "One lesson with its materials and every page's strokes.", IdIn, "read", ALL)
def lesson_get(ctx: ToolContext, d: IdIn) -> ToolResult:
    r = _lesson(ctx, d.id)
    ink = [{"id": str(k.id), "version": k.version, **{x: k.data[x] for x in ("file_id", "page", "strokes")}}
           for k in R.listing(ctx, "class", "ink", limit=20000) if k.data.get("lesson_id") == str(r.id)]
    names = {str(s.id): s.data.get("name", "") for s in R.listing(ctx, "students", "student", limit=5000)} \
        if ctx.role in STAFF_ROLES else {}
    return ToolResult({**R.out(r), "files": _files_out(ctx, r.data.get("file_ids", [])), "ink": ink,
                       "student_names": [names.get(s, "") for s in r.data.get("student_ids", [])] if names else []})


class InkIn(BaseModel):
    lesson_id: UUID
    file_id: UUID
    page: int = Field(ge=1, le=2000)
    strokes: List[Stroke] = Field(max_length=MAX_STROKES)
    version: Optional[int] = None  # version the client last saw; None = first save of this page


def _ink_record(ctx: ToolContext, lid: str, fid: str, page: int) -> Optional[Record]:
    for k in R.listing(ctx, "class", "ink", limit=20000):
        if k.data.get("lesson_id") == lid and k.data.get("file_id") == fid and k.data.get("page") == page:
            return k
    return None


@tool("class.ink_save", "판서 저장", "Replace one page's strokes (optimistic version check).", InkIn, "reversible",
      STAFF_ASSIST, flow=False)
def ink_save(ctx: ToolContext, d: InkIn) -> ToolResult:
    les = _lesson(ctx, d.lesson_id)
    fid = str(d.file_id)
    if fid not in les.data.get("file_ids", []):
        raise ToolError("이 수업의 자료가 아니에요.", code="bad_input", status=400)
    strokes = [s.model_dump() for s in d.strokes]
    k = _ink_record(ctx, str(les.id), fid, d.page)
    if k is None:
        if d.version not in (None, 0):
            raise ToolError("다른 화면에서 이 쪽 판서가 바뀌었어요. 새로 불러올게요.", code="conflict", status=409)
        k = R.create(ctx, "class", "ink", {"lesson_id": str(les.id), "file_id": fid, "page": d.page, "strokes": strokes})
        undo = {"tool": "class.ink_clear", "input": {"id": str(k.id)}}
    else:
        if d.version is None or d.version != k.version:
            raise ToolError("다른 화면에서 이 쪽 판서가 바뀌었어요. 새로 불러올게요.", code="conflict", status=409)
        before = R.update(ctx, k, {**k.data, "strokes": strokes}, expected_version=d.version)
        undo = {"tool": "core.record_restore", "input": {"record_id": str(k.id), "version": before}}
    ctx.emit("class.ink_saved", id=str(les.id), page=d.page)
    return ToolResult({"id": str(k.id), "version": k.version, "strokes": len(strokes)},
                      f"{d.page}쪽 판서를 저장해요 (획 {len(strokes)}개).", undo)


@tool("class.ink_clear", "판서 지우기", "Delete one page's ink record (restorable).", IdIn, "reversible", STAFF_ASSIST, flow=False)
def ink_clear(ctx: ToolContext, d: IdIn) -> ToolResult:
    k = R.get(ctx, "class", "ink", d.id)
    before = R.delete(ctx, k)
    return ToolResult({"id": str(k.id)}, f"{k.data.get('page')}쪽 판서를 지워요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(k.id), "version": before}})


# ---------------------------------------------------------------- 판서본 PDF


def render_board(ctx: ToolContext, les: Record) -> bytes:
    """Every material page in order, with its strokes drawn on top as vectors. Images become one page each."""
    from pypdf import PdfReader, PdfWriter
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen import canvas

    ink = {(k.data["file_id"], k.data["page"]): k.data.get("strokes", [])
           for k in R.listing(ctx, "class", "ink", limit=20000) if k.data.get("lesson_id") == str(les.id)}
    out = PdfWriter()

    def overlay(w: float, h: float, strokes: List[Dict[str, Any]], image: Optional[bytes] = None) -> Any:
        buf = io.BytesIO()
        c = canvas.Canvas(buf, pagesize=(w, h))
        if image is not None:
            c.drawImage(ImageReader(io.BytesIO(image)), 0, 0, width=w, height=h)
        c.setLineCap(1)
        c.setLineJoin(1)
        for s in strokes:
            r, g, b = COLORS.get(s.get("c", "k"), COLORS["k"])
            if s.get("hl"):
                c.setStrokeColorRGB(r, g, b, alpha=0.35)
            else:
                c.setStrokeColorRGB(r, g, b, alpha=1)
            c.setLineWidth(max(0.4, float(s.get("w", 0.004)) * w))
            pts = s.get("p", [])
            if len(pts) == 1:
                x, y = pts[0]
                c.setFillColorRGB(r, g, b, alpha=0.35 if s.get("hl") else 1)
                c.circle(x * w, h - y * h, max(0.3, float(s.get("w", 0.004)) * w / 2), stroke=0, fill=1)
                continue
            p = c.beginPath()
            p.moveTo(pts[0][0] * w, h - pts[0][1] * h)
            for x, y in pts[1:]:
                p.lineTo(x * w, h - y * h)
            c.drawPath(p, stroke=1, fill=0)
        c.showPage()
        c.save()
        return PdfReader(io.BytesIO(buf.getvalue())).pages[0]

    for fid in les.data.get("file_ids", []):
        f = ctx.db.get(StoredFile, UUID(fid))
        if f is None or f.deleted_at is not None:
            continue
        data = storage().get(f.key)
        if f.mime == "application/pdf":
            rd = PdfReader(io.BytesIO(data))
            for i, pg in enumerate(rd.pages, 1):
                out.add_page(pg)
                strokes = ink.get((fid, i))
                if strokes:
                    np = out.pages[-1]
                    w, h = float(np.mediabox.width), float(np.mediabox.height)
                    ov = overlay(w, h, strokes)
                    from pypdf import Transformation

                    np.merge_transformed_page(ov, Transformation().translate(float(np.mediabox.left), float(np.mediabox.bottom)))
        else:
            from PIL import Image

            iw, ih = Image.open(io.BytesIO(data)).size
            w = 595.0
            h = ih * w / iw
            out.add_page(overlay(w, h, ink.get((fid, 1), []), image=data))
    if not out.pages:
        raise ToolError("수업 자료가 없어서 판서본을 만들 수 없어요.", code="bad_input", status=400)
    o = io.BytesIO()
    out.write(o)
    return o.getvalue()


@tool("class.render", "판서본 PDF 만들기", "Build the 판서본 PDF (materials + strokes, vector) and attach it to the lesson.",
      IdIn, "reversible", STAFF_ASSIST)
def class_render(ctx: ToolContext, d: IdIn) -> ToolResult:
    les = _lesson(ctx, d.id)
    pdf = render_board(ctx, les)
    f = save(ctx.db, ctx.workspace_id, f"{les.data['date']} {les.data['title']} 판서.pdf", pdf, "application/pdf",
             ctx.actor_id, audience="staff")
    before = R.update(ctx, les, {**les.data, "board_file_id": str(f.id)})
    from pypdf import PdfReader

    pages = len(PdfReader(io.BytesIO(pdf)).pages)
    return ToolResult({**R.out(les), "pages": pages}, f"판서본 PDF {pages}쪽을 만들어요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(les.id), "version": before}})


def _verify_render(ctx: ToolContext, d: IdIn, res: ToolResult) -> Optional[str]:
    f = ctx.db.get(StoredFile, UUID(res.output["board_file_id"]))
    return None if f is not None and storage().get(f.key)[:4] == b"%PDF" else "판서본 PDF가 만들어지지 않았어요"


class_render.verify = _verify_render


@tool("class.publish", "학생에게 공개", "Show the lesson (materials + 판서본) to its students in 수업 자료실. Parents never see it.",
      IdIn, "reversible", STAFF_ASSIST)
def class_publish(ctx: ToolContext, d: IdIn) -> ToolResult:
    les = _lesson(ctx, d.id)
    if not les.data.get("student_ids"):
        raise ToolError("이 수업에 학생이 없어요. 먼저 학생을 넣어 주세요.", code="bad_input", status=400)
    data = dict(les.data)
    if les.data.get("file_ids"):
        pdf = render_board(ctx, les)  # always publish the latest strokes
        f = save(ctx.db, ctx.workspace_id, f"{les.data['date']} {les.data['title']} 판서.pdf", pdf, "application/pdf",
                 ctx.actor_id, audience="staff")
        data["board_file_id"] = str(f.id)
    data["published_at"] = now_utc().isoformat()
    before = R.update(ctx, les, data)
    ctx.emit("class.published", id=str(les.id), student_ids=les.data.get("student_ids", []))
    n = len(les.data.get("student_ids", []))
    return ToolResult(R.out(les), f"'{les.data['title']}' 수업을 학생 {n}명에게 공개해요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(les.id), "version": before}})


@tool("class.unpublish", "공개 끄기", "Hide the lesson from students again.", IdIn, "reversible", STAFF_ASSIST)
def class_unpublish(ctx: ToolContext, d: IdIn) -> ToolResult:
    les = _lesson(ctx, d.id)
    before = R.update(ctx, les, {**les.data, "published_at": None})
    return ToolResult(R.out(les), "학생 공개를 꺼요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(les.id), "version": before}})


class RecentProps(BaseModel):
    title: str = "수업 자료실"
    limit: int = Field(default=6, ge=1, le=30)


classroom = registry.register(Module(
    id="class", version="1.0.0", title="수업(CLASS)",
    description="PDF·사진 자료 위에 판서하며 수업, 판서본 PDF, 학생 수업 자료실(학부모 제외)",
    depends_on=["students"],
    tools=[_les["create"], _les["update"], _les["delete"], lesson_list, lesson_get, ink_save, ink_clear,
           class_render, class_publish, class_unpublish],
    blocks=[BlockDef("class.recent", "수업 자료실", frozenset({"student", "teacher"}), RecentProps, "class.lesson_list")],
    events=events_for("class", "lesson") + ["class.ink_saved", "class.published"],
))


def student_can_read_class_file(ctx: ToolContext, fid: str) -> bool:
    for r in R.listing(ctx, "class", "lesson", limit=5000):
        if lesson_visible(ctx, r) and (fid in r.data.get("file_ids", []) or r.data.get("board_file_id") == fid):
            return True
    return False
