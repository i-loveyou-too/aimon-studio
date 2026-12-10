"""EDUCATION modules: files, bank, paper (PDF), solve + auto-grade, grade.mark, FIX/PATCH, report + share link."""

from __future__ import annotations

import io
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from pypdf import PdfReader

from studio.modules.education import grade_marks, norm_answer

KST = ZoneInfo("Asia/Seoul")


def png(w=400, h=160, color=(250, 250, 245)):
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (w, h), color)
    ImageDraw.Draw(im).text((10, 10), "x^2 + 3x = 0", fill=(0, 0, 0))
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def upload(u, w, data, name="q.png", mime="image/png", audience="staff"):
    return u.client.post(f"/w/{w}/files", headers=u.h, files={"file": (name, data, mime)}, data={"audience": audience})


@pytest.fixture()
def edu(room):
    for m in ("bank", "paper", "grade", "solve", "fix", "report"):
        room.t.out(room.w, "core.module_install", {"module_id": m})
    return room


def make_items(t, w, n=4):
    items = []
    answers = ["3", "12", "①", ""]
    for i in range(n):
        f = upload(t, w, png()).json()
        it = t.out(w, "bank.item_create", {
            "source": "2025 6월 평가원", "no": i + 1, "form": "short" if i == 1 else ("essay" if i == 3 else "choice"),
            "answer": answers[i % 4], "points": 3 + (i % 2), "unit": ["수열", "극한", "수열", "미분"][i % 4], "area": "공통",
            "file_id": f["id"], "rights": "internal"})["output"]
        items.append(it)
    return items


# ---------------------------------------------------------------- grading port


def test_grading_rules_ported_from_aimon():
    assert norm_answer("③") == "3" and norm_answer(" 007 ") == "7" and norm_answer("1/2") == "1/2" and norm_answer(None) == ""
    items = [{"id": "a", "form": "choice", "answer": "3", "points": 3}, {"id": "b", "form": "short", "answer": "12", "points": 4},
             {"id": "c", "form": "essay", "answer": "", "points": 5},
             {"id": "d", "form": "choice", "answer": "2", "points": 3, "answer_status": "unverified"}]
    g = grade_marks(items, {"a": "③", "b": "13", "c": "풀이", "d": "2"})
    assert [m["correct"] for m in g["marks"]] == [True, False, None, None]
    assert g["wrong"] == ["b"] and g["pending"] == ["c", "d"] and g["correct_count"] == 1 and g["score"] == 3
    g2 = grade_marks(items, {"a": "3"}, {"c": {"correct": True}, "d": {"correct": False}})
    assert g2["pending"] == [] and g2["score"] == 3 + 5 and g2["wrong"] == ["b", "d"]
    # a graded item without points makes the score unknowable, not zero
    assert grade_marks([{"id": "x", "form": "choice", "answer": "1"}], {"x": "1"})["score"] is None


# ---------------------------------------------------------------- files


def test_files_upload_access_and_isolation(edu, make_user):
    t, w = edu.t, edu.w
    r = upload(t, w, b"not an image", name="x.exe", mime="application/octet-stream")
    assert r.status_code == 422
    f = upload(t, w, png()).json()
    assert f["mime"] == "image/png" and f["size"] > 0
    assert t.get(f"/w/{w}/files/{f['id']}").content[:4] == b"\x89PNG"
    # a staff-only file is hidden from students and parents until it's on their worksheet
    assert edu.s.get(f"/w/{w}/files/{f['id']}").status_code == 404
    assert edu.p.get(f"/w/{w}/files/{f['id']}").status_code == 404
    # another workspace can't see it, even with the id
    o = make_user("남")
    w2 = o.channel()
    assert o.get(f"/w/{w2}/files/{f['id']}").status_code == 404
    assert o.get(f"/w/{w}/files/{f['id']}").status_code in (403, 404)
    # an item can't point at a file of another workspace
    f2 = upload(o, w2, png()).json()
    r = t.tool(w, "bank.item_create", {"form": "choice", "answer": "1", "file_id": f2["id"]}, ok=False)
    assert r.status_code == 404


# ---------------------------------------------------------------- bank + paper


def test_bank_search_stats_and_staff_only(edu):
    t, w = edu.t, edu.w
    make_items(t, w)
    t.out(w, "bank.item_create", {"form": "choice", "answer": "", "answer_status": "unverified", "unit": "수열", "source": "자체"})
    s = t.out(w, "bank.search", {"unit": "수열"})["output"]
    assert len(s["items"]) == 3
    st = t.out(w, "bank.stats")["output"]
    assert st["total"] == 5 and st["unverified"] >= 1
    assert edu.s.tool(w, "bank.item_list", ok=False).status_code == 403
    assert edu.s.tool(w, "bank.search", {}, ok=False).status_code == 403


def test_paper_render_makes_a_real_pdf(edu):
    t, w = edu.t, edu.w
    items = make_items(t, w)
    p = t.out(w, "paper.paper_create", {"title": "수열 클리닉 1회", "item_ids": [i["id"] for i in items], "layout": "two"})["output"]
    r = t.out(w, "paper.render", {"id": p["id"]})
    assert r["output"]["pages"] >= 1 and r["output"]["file_id"]
    pdf = t.get(f"/w/{w}/files/{r['output']['file_id']}").content
    reader = PdfReader(io.BytesIO(pdf))
    assert pdf[:4] == b"%PDF" and len(reader.pages) == r["output"]["pages"]
    assert "수열 클리닉 1회" in reader.pages[0].extract_text()
    # one-column layout of many items spans several pages
    many = items * 6
    p2 = t.out(w, "paper.paper_create", {"title": "긴 학습지", "item_ids": [i["id"] for i in many], "layout": "one"})["output"]
    assert t.out(w, "paper.render", {"id": p2["id"]})["output"]["pages"] >= 3
    # undo of render detaches the file
    t.post(f"/w/{w}/runs/{r['run_id']}/undo")
    assert t.out(w, "paper.paper_get", {"id": p["id"]})["output"].get("file_id") is None


# ---------------------------------------------------------------- solve + grade + fix


def assign(edu, items, students=None):
    t, w = edu.t, edu.w
    p = t.out(w, "paper.paper_create", {"title": "수열 숙제", "item_ids": [i["id"] for i in items]})["output"]
    t.out(w, "paper.render", {"id": p["id"]})
    a = t.out(w, "solve.assign", {"paper_id": p["id"], "student_ids": students or [edu.yj["id"]], "due": "2027-01-10"})
    return p, a


def test_assign_submit_autograde_and_hidden_answers(edu):
    t, w, s = edu.t, edu.w, edu.s
    items = make_items(t, w)
    p, a = assign(edu, items, [edu.yj["id"], edu.jr["id"]])
    assert "solve.assigned" in [e["event"] for e in a["events"]]
    mine = s.out(w, "solve.list")["output"]["items"]
    assert len(mine) == 1 and mine[0]["status"] == "assigned"
    aid = mine[0]["id"]
    # 주리 can't see or submit 윤지's assignment
    assert edu.s2.tool(w, "solve.get", {"id": aid}, ok=False).status_code in (403, 404)
    view = s.out(w, "solve.get", {"id": aid})["output"]
    assert len(view["items"]) == 4 and all("answer" not in i for i in view["items"])
    # the student can open the question images and the worksheet PDF now
    assert s.get(f"/w/{w}/files/{view['items'][0]['file_id']}").status_code == 200
    assert s.get(f"/w/{w}/files/{view['paper_file_id']}").status_code == 200
    assert edu.s2.get(f"/w/{w}/files/{view['items'][0]['file_id']}").status_code in (200, 404)
    # draft keeps status
    s.out(w, "solve.submit", {"id": aid, "answers": {items[0]["id"]: "3"}, "final": False})
    assert s.out(w, "solve.get", {"id": aid})["output"]["assignment"]["status"] == "assigned"
    ans = {items[0]["id"]: "③", items[1]["id"]: "13", items[2]["id"]: "1", items[3]["id"]: "서술"}
    sub = s.out(w, "solve.submit", {"id": aid, "answers": ans})
    res = sub["output"]["result"]
    assert [m["correct"] for m in res["marks"]] == [True, False, True, None]
    assert sub["output"]["status"] == "submitted"  # the essay waits for the teacher
    assert {e["event"] for e in sub["events"]} >= {"solve.submitted"}
    # teacher marks the essay -> graded, wrong item goes into FIX automatically
    g = t.out(w, "grade.mark", {"id": aid, "item_id": items[3]["id"], "correct": False, "feedback": "부호 확인"})
    assert g["output"]["status"] == "graded" and g["output"]["result"]["wrong"] == [items[1]["id"], items[3]["id"]]
    assert "grade.graded" in [e["event"] for e in g["events"]]
    due = t.out(w, "fix.due", {"student_id": edu.yj["id"], "until": "2099-01-01"})["output"]
    assert sorted(x["item_id"] for x in due["items"]) == sorted([items[1]["id"], items[3]["id"]])
    # graded: answers visible now; a graded assignment can't be resubmitted by the student
    v2 = s.out(w, "solve.get", {"id": aid})["output"]
    assert v2["items"][1]["answer"] == "12"
    assert s.tool(w, "solve.submit", {"id": aid, "answers": ans}, ok=False).status_code == 409
    # parent sees the score in the list
    lst = edu.p.out(w, "solve.list")["output"]["items"]
    assert lst[0]["score"] == 3 + 3 and lst[0]["wrong_count"] == 2


def test_fix_cycle_patch_paper_and_undo(edu):
    t, w, s = edu.t, edu.w, edu.s
    items = make_items(t, w)
    p, a = assign(edu, items[:3])
    aid = a["output"]["assignments"][0]["id"]
    s.out(w, "solve.submit", {"id": aid, "answers": {items[0]["id"]: "1", items[1]["id"]: "12", items[2]["id"]: "2"}})
    reviews = t.out(w, "fix.due", {"student_id": edu.yj["id"], "until": "2099-01-01"})["output"]["items"]
    assert len(reviews) == 2
    tomorrow = (datetime.now(KST).date() + timedelta(days=1)).isoformat()
    assert all(r["due"] == tomorrow for r in reviews)
    # student answers a review: right -> step 1 (3 days after 1st), wrong -> back to step 0
    r0 = next(r for r in reviews if r["item_id"] == items[0]["id"])
    ok = s.out(w, "fix.result", {"id": r0["id"], "answer": "③"})
    assert ok["output"]["passed"] is True and ok["output"]["step"] == 1
    r2 = next(r for r in reviews if r["item_id"] == items[2]["id"])
    bad = s.out(w, "fix.result", {"id": r2["id"], "answer": "5"})
    assert bad["output"]["passed"] is False and bad["output"]["step"] == 0
    # the other student can't record a result for 윤지
    assert edu.s2.tool(w, "fix.result", {"id": r0["id"], "passed": True}, ok=False).status_code in (403, 404)
    # PATCH: collect due reviews into a worksheet and assign it, then undo all of it
    mk = t.out(w, "fix.make_paper", {"student_id": edu.yj["id"], "until": "2099-01-01"})
    assert mk["output"]["count"] == 2 and "PATCH" in mk["output"]["paper"]["title"]
    assert len(s.out(w, "solve.list")["output"]["items"]) == 2
    u = t.post(f"/w/{w}/runs/{mk['run_id']}/undo")
    assert u.status_code == 200, u.text
    assert len(s.out(w, "solve.list")["output"]["items"]) == 1
    # undo of the undo brings it back (restore_many is itself undoable)
    t.post(f"/w/{w}/runs/{u.json()['run_id']}/undo")
    assert len(s.out(w, "solve.list")["output"]["items"]) == 2
    # cancel reviews + undo
    c = t.out(w, "fix.cancel", {"ids": [r0["id"], r2["id"]]})
    assert t.out(w, "fix.due", {"student_id": edu.yj["id"], "until": "2099-01-01"})["output"]["count"] == 0
    t.post(f"/w/{w}/runs/{c['run_id']}/undo")
    assert t.out(w, "fix.due", {"student_id": edu.yj["id"], "until": "2099-01-01"})["output"]["count"] == 2


def test_unassign_and_auto_schedule_off(edu):
    t, w, s = edu.t, edu.w, edu.s
    t.out(w, "core.module_configure", {"module_id": "fix", "settings": {"auto_schedule": False, "review_days": [2, 5]}})
    items = make_items(t, w)
    p, a = assign(edu, items[:2])
    aid = a["output"]["assignments"][0]["id"]
    s.out(w, "solve.submit", {"id": aid, "answers": {items[0]["id"]: "9", items[1]["id"]: "9"}})
    assert t.out(w, "fix.due", {"until": "2099-01-01"})["output"]["count"] == 0
    sch = t.out(w, "fix.schedule", {"assignment_id": aid})
    assert len(sch["output"]["reviews"]) == 2
    assert sch["output"]["reviews"][0]["due"] == (datetime.now(KST).date() + timedelta(days=2)).isoformat()
    un = t.out(w, "solve.unassign", {"ids": [aid]})
    assert s.out(w, "solve.list")["output"]["items"] == []
    t.post(f"/w/{w}/runs/{un['run_id']}/undo")
    assert len(s.out(w, "solve.list")["output"]["items"]) == 1


# ---------------------------------------------------------------- report


def test_report_build_publish_and_share_link(edu):
    t, w, s, par = edu.t, edu.w, edu.s, edu.p
    items = make_items(t, w)
    p, a = assign(edu, items[:3])
    aid = a["output"]["assignments"][0]["id"]
    s.out(w, "solve.submit", {"id": aid, "answers": {items[0]["id"]: "3", items[1]["id"]: "11", items[2]["id"]: "1"}})
    now = datetime.now(KST)
    t.out(w, "calendar.event_create", {"title": "윤지 수업", "kind": "lesson", "student_id": edu.yj["id"],
                                       "starts_at": now.replace(microsecond=0).isoformat()})
    today = now.date()
    rep = t.out(w, "report.build", {"student_id": edu.yj["id"], "start": (today - timedelta(days=6)).isoformat(),
                                    "end": today.isoformat()})["output"]
    st = rep["stats"]
    assert len(st["lessons"]) == 1 and st["worksheets"][0]["correct"] == 2
    assert {u["unit"]: u["rate"] for u in st["units"]} == {"극한": 0, "수열": 100}
    assert st["reviews"]["waiting"] == 1
    # unpublished: students/parents don't see it
    assert par.out(w, "report.report_list")["output"]["items"] == []
    assert par.tool(w, "report.report_get", {"id": rep["id"]}, ok=False).status_code in (403, 404)
    t.out(w, "report.comment", {"id": rep["id"], "comment": "극한 계산 실수를 줄여 보자."})
    # publish is irreversible: needs explicit approval even from the UI
    r = t.tool(w, "report.publish", {"id": rep["id"]}, ok=False)
    assert r.status_code == 409 and r.json()["error"]["code"] == "needs_approval"
    pub = t.out(w, "report.publish", {"id": rep["id"]}, approved=True)["output"]
    tok = pub["share_token"]
    assert par.out(w, "report.report_list")["output"]["items"][0]["comment"].startswith("극한")
    assert edu.s2.out(w, "report.report_list")["output"]["items"] == []
    # link works logged out, shows no token and no other data
    edu.t.client.cookies.clear()
    pub_view = edu.t.client.get(f"/public/{w}/report/{tok}")
    assert pub_view.status_code == 200, pub_view.text
    body = pub_view.json()
    assert body["student"]["name"] == "정윤지" and "share_token" not in body["report"]
    assert edu.t.client.get(f"/public/{w}/report/{'x' * 24}").status_code == 404
    # turning it off kills the link
    t.out(w, "report.unpublish", {"id": rep["id"]})
    assert edu.t.client.get(f"/public/{w}/report/{tok}").status_code == 404


# ---------------------------------------------------------------- agent rules for EDUCATION

NOW = "2027-01-06T10:00:00+09:00"  # Wednesday


def agent(u, w, text):
    r = u.post(f"/w/{w}/agent/plan", {"text": text, "now": NOW})
    assert r.status_code == 200, r.text
    return r.json()


def test_agent_fix_paper_report_and_assign(edu):
    t, w, s = edu.t, edu.w, edu.s
    items = make_items(t, w)
    p, a = assign(edu, items[:2])
    s.out(w, "solve.submit", {"id": a["output"]["assignments"][0]["id"], "answers": {items[0]["id"]: "9", items[1]["id"]: "12"}})

    pl = agent(t, w, "윤지 오답 복습지 만들어서 내줘")
    assert [x["tool"] for x in pl["steps"]] == ["fix.make_paper"] and pl["error"] is None, pl
    assert pl["preview"][0]["output"]["count"] == 1
    ex = t.post(f"/w/{w}/agent/execute", {"text": pl["text"], "steps": pl["steps"]})
    assert ex.status_code == 200, ex.text
    assert len(s.out(w, "solve.list")["output"]["items"]) == 2

    pl = agent(t, w, "윤지 이번 주 리포트 만들어줘")
    st = pl["steps"]
    assert [x["tool"] for x in st] == ["report.build"] and st[0]["input"]["start"] == "2027-01-04" and st[0]["input"]["end"] == "2027-01-06"
    pl = agent(t, w, "지난주 리포트 학생 전체 뽑아줘")
    assert len(pl["steps"]) == 2 and pl["steps"][0]["input"]["start"] == "2026-12-28" and pl["steps"][0]["input"]["end"] == "2027-01-03"

    pl = agent(t, w, "주리한테 수열 숙제 금요일까지 내줘")
    assert [x["tool"] for x in pl["steps"]] == ["solve.assign"], pl
    assert pl["steps"][0]["input"]["student_ids"] == [edu.jr["id"]] and pl["steps"][0]["input"]["due"] == "2027-01-08"

    # no name -> it asks instead of guessing
    pl = agent(t, w, "오답 복습지 만들어줘")
    assert pl["steps"] == [] and "이름" in pl["summary"]


def test_agent_turns_education_modules_on(make_user):
    u = make_user()
    w = u.channel()
    pl = agent(u, w, "오답 복습 기능 켜줘")
    assert [x["input"]["module_id"] for x in pl["steps"]] == ["students", "bank", "paper", "grade", "solve", "fix"]


def test_pdf_question_pages_are_merged_as_is(edu):
    """A question kept as a PDF page (no LaTeX conversion) lands in the worksheet as the original vector page."""
    from reportlab.lib.pagesizes import A5
    from reportlab.pdfgen import canvas

    t, w = edu.t, edu.w
    b = io.BytesIO()
    c = canvas.Canvas(b, pagesize=A5)
    for n in (1, 2):
        c.drawString(40, 500, f"ORIGINAL-QUESTION-PAGE-{n}")
        c.showPage()
    c.save()
    f = upload(t, w, b.getvalue(), name="exam.pdf", mime="application/pdf").json()
    it = t.out(w, "bank.item_create", {"source": "자체 모의", "no": 7, "form": "choice", "answer": "2", "file_id": f["id"], "page": 2})["output"]
    p = t.out(w, "paper.paper_create", {"title": "PDF 문항", "item_ids": [it["id"]], "layout": "one"})["output"]
    r = t.out(w, "paper.render", {"id": p["id"]})
    pdf = PdfReader(io.BytesIO(t.get(f"/w/{w}/files/{r['output']['file_id']}").content))
    text = pdf.pages[0].extract_text()
    assert "ORIGINAL-QUESTION-PAGE-2" in text and "ORIGINAL-QUESTION-PAGE-1" not in text and "PDF 문항" in text


def test_solution_tags_difficulty_edit_and_solution_after_grading(edu):
    t, w, s = edu.t, edu.w, edu.s
    items = make_items(t, w, 1)
    it = items[0]
    sol = upload(t, w, png(color=(240, 255, 240)), name="sol.png").json()
    # a missing file is refused, a real one is kept; tags and difficulty are edited the same way
    assert t.tool(w, "bank.item_update", {"id": it["id"], "changes": {"solution_file_id": "00000000-0000-0000-0000-000000000000"}}, ok=False).status_code == 404
    up = t.out(w, "bank.item_update", {"id": it["id"], "changes": {"solution_file_id": sol["id"], "tags": ["킬러", "등비"], "difficulty": 5}})["output"]
    assert up["solution_file_id"] == sol["id"] and up["tags"] == ["킬러", "등비"] and up["difficulty"] == 5
    assert t.tool(w, "bank.item_update", {"id": it["id"], "changes": {"difficulty": 9}}, ok=False).status_code in (400, 422)
    assert [x["id"] for x in t.out(w, "bank.search", {"tags": ["킬러"], "difficulty": 5})["output"]["items"]] == [it["id"]]
    # the student sees the solution only after grading
    p, a = assign(edu, items, [edu.yj["id"]])
    aid = s.out(w, "solve.list")["output"]["items"][0]["id"]
    assert not s.out(w, "solve.get", {"id": aid})["output"]["items"][0].get("solution_file_id")
    assert s.get(f"/w/{w}/files/{sol['id']}").status_code in (403, 404)
    s.out(w, "solve.submit", {"id": aid, "answers": {it["id"]: "3"}})
    v = s.out(w, "solve.get", {"id": aid})["output"]
    assert v["assignment"]["status"] == "graded" and v["items"][0]["solution_file_id"] == sol["id"]
    assert s.get(f"/w/{w}/files/{sol['id']}").status_code == 200
