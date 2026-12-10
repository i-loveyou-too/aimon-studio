"""PERSONAL AI: today's plan from real records, context notes with expiry, suggestion cards → accept/undo → automation."""

from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from test_module_education import assign, edu, make_items  # noqa: F401  (edu is a fixture)

KST = ZoneInfo("Asia/Seoul")


def today():
    return datetime.now(KST).date()


@pytest.fixture()
def co(edu):
    edu.t.out(edu.w, "core.module_install", {"module_id": "coach"})
    return edu


def plan(u, w, text, **kw):
    r = u.post(f"/w/{w}/agent/plan", {"text": text, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_student_today_is_real_and_prioritized(co):
    t, w, s, p = co.t, co.w, co.s, co.p
    d = today()
    items = make_items(t, w)
    assign(co, items[:1])  # due 2027-01-10: not urgent
    paper = t.out(w, "paper.paper_create", {"title": "오늘 마감", "item_ids": [items[1]["id"]]})["output"]
    t.out(w, "solve.assign", {"paper_id": paper["id"], "student_ids": [co.yj["id"]], "due": d.isoformat()})
    old = t.out(w, "paper.paper_create", {"title": "밀린 숙제", "item_ids": [items[2]["id"]]})["output"]
    t.out(w, "solve.assign", {"paper_id": old["id"], "student_ids": [co.yj["id"]], "due": (d - timedelta(days=2)).isoformat()})
    t.out(w, "calendar.event_create", {"title": "윤지 수업", "kind": "lesson", "student_id": co.yj["id"],
                                       "starts_at": datetime.combine(d, datetime.min.time(), KST).replace(hour=19).isoformat()})
    t.out(w, "checklist.list_create", {"title": "숙제", "student_id": co.yj["id"], "due": d.isoformat(),
                                       "items": [{"id": "i1", "text": "쎈 30쪽"}, {"id": "i2", "text": "오답노트"}]})
    t.out(w, "core.module_configure", {"module_id": "timer", "settings": {"daily_goal_minutes": 120}})
    out = s.out(w, "coach.today")
    its = out["output"]["items"]
    assert its[0]["title"] == "밀린 숙제" and "지남" in its[0]["why"]
    kinds = [i["kind"] for i in its]
    assert {"assignment", "event", "checklist", "study"} <= set(kinds)
    assert any(i["title"] == "오늘 마감" and i["why"] == "오늘 마감" for i in its)
    assert next(i for i in its if i["kind"] == "study")["action"] == {"tool": "timer.start", "input": {}}
    assert out["summary"].startswith("오늘 ") and "밀린 숙제" in out["summary"]
    # 주리 sees none of 윤지's; the parent sees 윤지's plan but no timer action (it's not theirs to start)
    assert all(i["title"] != "밀린 숙제" for i in co.s2.out(w, "coach.today")["output"]["items"])
    pk = [i["kind"] for i in p.out(w, "coach.today")["output"]["items"]]
    assert "assignment" in pk and "study" not in pk


def test_notes_expire_and_stay_private(co):
    t, w, s = co.t, co.w, co.s
    d = today()
    t.out(w, "coach.note_create", {"body": "이번 주 내신 대비 모드", "student_id": co.yj["id"], "expires": (d + timedelta(days=3)).isoformat()})
    t.out(w, "coach.note_create", {"body": "지난 이야기", "student_id": co.yj["id"], "expires": (d - timedelta(days=1)).isoformat()})
    s.out(w, "coach.note_create", {"body": "수학 1등급 목표"})
    notes = [n["body"] for n in s.out(w, "coach.today")["output"]["notes"]]
    assert notes == ["이번 주 내신 대비 모드", "수학 1등급 목표"]
    assert co.s2.out(w, "coach.today")["output"]["notes"] == []


def test_teacher_today_and_suggestions_accept_undo_promote(co):
    t, w, s = co.t, co.w, co.s
    items = make_items(t, w)
    # 5 wrong answers pile up for 윤지 → grading triggers the coach to look → a suggestion card appears by itself
    for i in range(2):
        paper = t.out(w, "paper.paper_create", {"title": f"묶음 {i}", "item_ids": [x["id"] for x in items[:3]]})["output"]
        a = t.out(w, "solve.assign", {"paper_id": paper["id"], "student_ids": [co.yj["id"]]})["output"]["assignments"][0]
        s.out(w, "solve.submit", {"id": a["id"], "answers": {}})
    t.out(w, "core.module_configure", {"module_id": "coach", "settings": {"wrong_pile": 3, "promote_after": 2}})
    sc = t.out(w, "coach.suggest_scan", {})
    kinds = sorted(x["kind"] for x in sc["output"]["made"])
    assert "wrong_pile" in kinds and "no_report" in kinds
    # scanning again doesn't duplicate open cards
    assert t.out(w, "coach.suggest_scan", {})["output"]["made"] == []
    cards = t.out(w, "coach.suggestions")["output"]["items"]
    wp = next(c for c in cards if c["kind"] == "wrong_pile" and c["student_id"] == co.yj["id"])
    assert s.tool(w, "coach.suggestion_accept", {"id": wp["id"]}, ok=False).status_code == 403
    acc = t.out(w, "coach.suggestion_accept", {"id": wp["id"]})
    assert "PATCH" in acc["summary"] and len(acc["output"]["runs"]) == 1
    assert len(s.out(w, "solve.list")["output"]["items"]) == 3
    # undo the accept: the PATCH worksheet goes away and the card is open again
    assert t.post(f"/w/{w}/runs/{acc['run_id']}/undo").status_code == 200
    assert len(s.out(w, "solve.list")["output"]["items"]) == 2
    assert any(c["id"] == wp["id"] for c in t.out(w, "coach.suggestions")["output"]["items"])
    # teacher's today lists the cards and the report gap
    td = t.out(w, "coach.today")["output"]["items"]
    assert {"suggestion", "report"} <= {i["kind"] for i in td}
    # accept no_report for both students → second accept of the same kind offers an automation
    nr = [c for c in t.out(w, "coach.suggestions")["output"]["items"] if c["kind"] == "no_report"]
    assert len(nr) == 2
    t.out(w, "core.project_create", {"slug": "sys", "name": "상승수학"})
    t.out(w, "coach.suggestion_accept", {"id": nr[0]["id"]})
    second = t.out(w, "coach.suggestion_accept", {"id": nr[1]["id"]})
    promo = second["output"]["promote"]
    assert promo and promo["kind"] == "promote" and "매주 일요일" in promo["title"]
    done = t.out(w, "coach.suggestion_accept", {"id": promo["id"]})
    pid = t.out(w, "core.project_list")["output"]["projects"][0]["id"]
    flows = t.out(w, "core.spec_get", {"project_id": pid})["output"]["spec"]["flows"]
    assert [f["id"] for f in flows] == ["weekly-report"] and flows[0]["enabled"]
    assert "자동화" in done["summary"] or done["output"]["runs"]
    # dismiss
    rest = t.out(w, "coach.suggestions")["output"]["items"]
    if rest:
        dm = t.out(w, "coach.suggestion_dismiss", {"id": rest[0]["id"]})
        assert all(c["id"] != rest[0]["id"] for c in t.out(w, "coach.suggestions")["output"]["items"])
        t.post(f"/w/{w}/runs/{dm['run_id']}/undo")
        assert any(c["id"] == rest[0]["id"] for c in t.out(w, "coach.suggestions")["output"]["items"])


def test_grading_makes_the_coach_look(co):
    t, w, s = co.t, co.w, co.s
    t.out(w, "core.module_configure", {"module_id": "coach", "settings": {"wrong_pile": 2}})
    t.out(w, "core.module_configure", {"module_id": "fix", "settings": {"review_days": [0, 3, 7]}})  # due today
    items = make_items(t, w)
    _, a = assign(co, items[:3])
    s.out(w, "solve.submit", {"id": a["output"]["assignments"][0]["id"], "answers": {}})
    cards = t.out(w, "coach.suggestions")["output"]["items"]
    assert any(c["kind"] == "wrong_pile" and c["student_id"] == co.yj["id"] for c in cards), cards


def test_agent_coach_sentences(co):
    t, w, s = co.t, co.w, co.s
    pl = plan(s, w, "오늘 뭐 해야 해?")
    assert [x["tool"] for x in pl["steps"]] == ["coach.today"] and pl["error"] is None
    assert pl["preview"][0]["summary"].startswith("오늘")
    pl = plan(t, w, "윤지 오늘 할 일 뭐야")
    assert pl["steps"][0]["input"] == {"student_id": co.yj["id"]}
    pl = plan(t, w, "기억해: 윤지 이번 주 내신 대비 모드, 숙제 줄이기", now="2027-01-06T10:00:00+09:00")
    st = pl["steps"][0]
    assert st["tool"] == "coach.note_create" and st["input"]["student_id"] == co.yj["id"] and st["input"]["expires"] == "2027-01-10"
    pl = plan(t, w, "반 전체 한번 살펴봐줘")
    assert [x["tool"] for x in pl["steps"]] == ["coach.suggest_scan"]
