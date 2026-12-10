"""CLASS: lessons on PDF/image materials, 판서 strokes with version checks, 판서본 PDF, student-only 수업 자료실."""

from __future__ import annotations

import io

import pytest
from pypdf import PdfReader

from tests.test_module_education import png, upload


def two_page_pdf() -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A4)
    for i in (1, 2):
        c.drawString(72, 760, f"Lesson page {i}")
        c.showPage()
    c.save()
    return b.getvalue()


@pytest.fixture()
def cls(room):
    room.t.out(room.w, "core.module_install", {"module_id": "class"})
    return room


def stroke(c="k", n=5, hl=False):
    return {"c": c, "w": 0.004, "hl": hl, "p": [[0.1 + i * 0.05, 0.2 + i * 0.01] for i in range(n)]}


def make_lesson(cls, students=None):
    t, w = cls.t, cls.w
    pdf = upload(t, w, two_page_pdf(), name="수열.pdf", mime="application/pdf").json()
    img = upload(t, w, png(600, 400), name="칠판.png").json()
    les = t.out(w, "class.lesson_create", {"title": "수열 2강", "date": "2026-12-10", "file_ids": [pdf["id"], img["id"]],
                                           "student_ids": students if students is not None else [cls.yj["id"]]})["output"]
    return les, pdf, img


def test_lesson_ink_versions_render_and_undo(cls):
    t, w = cls.t, cls.w
    les, pdf, img = make_lesson(cls)
    # first save of a page, then a save with the right version, then a stale one → 409
    a = t.out(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 2, "strokes": [stroke("r")]})
    v = a["output"]["version"]
    b = t.out(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 2, "version": v,
                                    "strokes": [stroke("r"), stroke("b", hl=True)]})
    assert b["output"]["strokes"] == 2
    assert t.tool(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 2, "version": v,
                                        "strokes": []}, ok=False).status_code == 409
    # a second tablet that never loaded this page can't create it over the existing one either
    assert t.tool(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 2, "version": 0,
                                        "strokes": []}, ok=False).status_code == 409
    t.out(w, "class.ink_save", {"lesson_id": les["id"], "file_id": img["id"], "page": 1, "strokes": [stroke(n=1)]})
    # bad input: colour, a file that is not part of the lesson
    assert t.tool(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 1,
                                        "strokes": [{"c": "purple", "p": [[0, 0]]}]}, ok=False).status_code in (400, 422)
    other = upload(t, w, png(), name="x.png").json()
    assert t.tool(w, "class.ink_save", {"lesson_id": les["id"], "file_id": other["id"], "page": 1,
                                        "strokes": []}, ok=False).status_code == 400
    g = t.out(w, "class.lesson_get", {"id": les["id"]})["output"]
    assert {(k["file_id"], k["page"]): len(k["strokes"]) for k in g["ink"]} == {(pdf["id"], 2): 2, (img["id"], 1): 1}
    assert g["student_names"] == ["정윤지"] and [f["name"] for f in g["files"]] == ["수열.pdf", "칠판.png"]
    # undo of the second save brings back one stroke
    assert t.post(f"/w/{w}/runs/{b['run_id']}/undo").status_code == 200
    g = t.out(w, "class.lesson_get", {"id": les["id"]})["output"]
    assert [len(k["strokes"]) for k in g["ink"] if k["page"] == 2] == [1]
    # 판서본: 2 PDF pages + 1 image page, strokes drawn as vectors on page 2
    r = t.out(w, "class.render", {"id": les["id"]})
    assert r["output"]["pages"] == 3
    data = t.get(f"/w/{w}/files/{r['output']['board_file_id']}").content
    rd = PdfReader(io.BytesIO(data))
    assert len(rd.pages) == 3 and "Lesson page 2" in rd.pages[1].extract_text()
    assert b" l" in rd.pages[1].get_contents().get_data() or b"l\n" in rd.pages[1].get_contents().get_data()
    # a lesson with a stranger's student id or a missing file is refused
    assert t.tool(w, "class.lesson_create", {"title": "x", "student_ids": ["00000000-0000-0000-0000-000000000000"]},
                  ok=False).status_code == 404
    assert t.tool(w, "class.lesson_create", {"title": "x", "file_ids": ["00000000-0000-0000-0000-000000000000"]},
                  ok=False).status_code == 404


def test_student_sees_published_lessons_only_parent_never(cls):
    t, w, s, s2, p = cls.t, cls.w, cls.s, cls.s2, cls.p
    les, pdf, img = make_lesson(cls)
    t.out(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 1, "strokes": [stroke()]})
    # not published yet: the student sees nothing, can't open the material
    assert s.out(w, "class.lesson_list")["output"]["items"] == []
    assert s.tool(w, "class.lesson_get", {"id": les["id"]}, ok=False).status_code in (403, 404)
    assert s.get(f"/w/{w}/files/{pdf['id']}").status_code in (403, 404)
    pub = t.out(w, "class.publish", {"id": les["id"]})
    assert "class.published" in [e["event"] for e in pub["events"]]
    board = pub["output"]["board_file_id"]
    mine = s.out(w, "class.lesson_list")["output"]["items"]
    assert [x["title"] for x in mine] == ["수열 2강"] and mine[0]["strokes"] == 1
    v = s.out(w, "class.lesson_get", {"id": les["id"]})["output"]
    assert len(v["ink"]) == 1 and v["student_names"] == []
    for fid in (pdf["id"], img["id"], board):
        assert s.get(f"/w/{w}/files/{fid}").status_code == 200
    # a student not in the lesson and the parent see nothing
    assert s2.out(w, "class.lesson_list")["output"]["items"] == []
    assert s2.get(f"/w/{w}/files/{board}").status_code in (403, 404)
    assert p.out(w, "class.lesson_list")["output"]["items"] == []
    assert p.tool(w, "class.lesson_get", {"id": les["id"]}, ok=False).status_code in (403, 404)
    assert p.get(f"/w/{w}/files/{board}").status_code in (403, 404)
    # students can't draw or publish
    assert s.tool(w, "class.ink_save", {"lesson_id": les["id"], "file_id": pdf["id"], "page": 1, "strokes": []},
                  ok=False).status_code == 403
    assert s.tool(w, "class.publish", {"id": les["id"]}, ok=False).status_code == 403
    # unpublish hides it again; undo of unpublish shows it again
    off = t.out(w, "class.unpublish", {"id": les["id"]})
    assert s.out(w, "class.lesson_list")["output"]["items"] == []
    assert t.post(f"/w/{w}/runs/{off['run_id']}/undo").status_code == 200
    assert len(s.out(w, "class.lesson_list")["output"]["items"]) == 1
    # month filter
    assert t.out(w, "class.lesson_list", {"month": "2026-11"})["output"]["items"] == []
    assert len(t.out(w, "class.lesson_list", {"month": "2026-12"})["output"]["items"]) == 1


def test_publish_needs_students(cls):
    les, _, _ = make_lesson(cls, students=[])
    assert cls.t.tool(cls.w, "class.publish", {"id": les["id"]}, ok=False).status_code == 400


def test_agent_turns_class_on(make_user):
    t = make_user("림쌤")
    w = t.channel()
    r = t.post(f"/w/{w}/agent/plan", {"text": "판서 기능 켜줘"}).json()
    assert [x["input"]["module_id"] for x in r["steps"]] == ["students", "class"], r
