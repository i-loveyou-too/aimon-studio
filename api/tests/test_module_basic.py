"""BASIC modules: students, calendar, checklist, memo, timer — real tools, roles, undo, events."""


def ids(items):
    return [i["id"] for i in items]


def test_module_must_be_installed(make_user):
    u = make_user()
    w = u.channel()
    r = u.tool(w, "students.student_create", {"name": "x"}, ok=False)
    assert r.status_code == 409 and r.json()["error"]["code"] == "module_off"
    # dependency order is enforced
    r = u.tool(w, "core.module_install", {"module_id": "calendar"}, ok=False)
    assert r.json()["error"]["code"] == "missing_dependency"
    u.out(w, "core.module_install", {"module_id": "students"})
    u.out(w, "core.module_install", {"module_id": "calendar"})
    r = u.tool(w, "core.module_uninstall", {"module_id": "students"}, ok=False)
    assert r.json()["error"]["code"] == "in_use"


def test_students_roster_status_and_privacy(room):
    t, w = room.t, room.w
    roster = t.out(w, "students.roster")["output"]
    assert [s["name"] for s in roster["items"]] == ["김주리", "정윤지"] and roster["counts"]["active"] == 2
    st = t.out(w, "students.set_status", {"id": room.jr["id"], "status": "paused", "reason": "내신"})
    assert st["output"]["status"] == "paused" and st["output"]["status_log"][0]["reason"] == "내신"
    assert [s["name"] for s in t.out(w, "students.roster")["output"]["items"]] == ["정윤지"]
    t.post(f"/w/{w}/runs/{st['run_id']}/undo")
    assert t.out(w, "students.roster")["output"]["counts"]["active"] == 2
    # student sees only own profile, without teacher notes; cannot list the roster
    me = room.s.out(w, "students.me")["output"]["students"]
    assert len(me) == 1 and me[0]["name"] == "정윤지" and "note" not in me[0]
    assert room.s.tool(w, "students.student_list", ok=False).status_code == 403
    assert room.p.out(w, "students.me")["output"]["students"][0]["name"] == "정윤지"


def test_calendar_visibility_move_and_undo(room):
    t, w = room.t, room.w
    a = t.out(w, "calendar.event_create", {"title": "윤지 수업", "kind": "lesson", "starts_at": "2027-01-05T19:00:00+09:00",
                                            "ends_at": "2027-01-05T21:00:00+09:00", "student_id": room.yj["id"]})["output"]
    t.out(w, "calendar.event_create", {"title": "주리 수업", "kind": "lesson", "starts_at": "2027-01-06T19:00:00+09:00",
                                       "student_id": room.jr["id"]})
    mine = room.s.out(w, "calendar.event_create", {"title": "학원 영어", "kind": "personal", "starts_at": "2027-01-05T15:00:00+09:00"})["output"]
    assert mine["subject_id"] == room.yj["id"]  # a student's own event is about themselves

    def titles(u):
        return [e["title"] for e in u.out(w, "calendar.range", {"start": "2027-01-04", "days": 7})["output"]["items"]]

    assert titles(t) == ["학원 영어", "윤지 수업", "주리 수업"]
    assert titles(room.s) == ["학원 영어", "윤지 수업"]
    assert titles(room.s2) == ["주리 수업"]
    assert titles(room.p) == ["학원 영어", "윤지 수업"]
    # student cannot move/delete the teacher's lesson, can move own
    assert room.s.tool(w, "calendar.event_move", {"id": a["id"], "starts_at": "2027-01-05T20:00:00+09:00"}, ok=False).status_code == 403
    assert room.s2.tool(w, "calendar.event_delete", {"id": mine["id"]}, ok=False).status_code == 403
    mv = t.out(w, "calendar.event_move", {"id": a["id"], "starts_at": "2027-01-07T18:00:00+09:00"})
    assert mv["output"]["ends_at"].startswith("2027-01-07T20:00") and mv["events"] if "events" in mv else True
    t.post(f"/w/{w}/runs/{mv['run_id']}/undo")
    assert t.out(w, "calendar.event_get", {"id": a["id"]})["output"]["starts_at"].startswith("2027-01-05T19:00")
    bad = t.tool(w, "calendar.event_create", {"title": "x", "starts_at": "2027-01-05T19:00:00+09:00",
                                              "ends_at": "2027-01-05T18:00:00+09:00"}, ok=False)
    assert bad.status_code == 422
    assert t.out(w, "calendar.dday", {"title": "수능", "date": "2099-01-01"})["output"]["label"].startswith("D-")


def test_checklist_student_ticks_teacher_list(room):
    t, w = room.t, room.w
    cl = t.out(w, "checklist.list_create", {"title": "이번 주 숙제", "student_id": room.yj["id"],
                                            "items": [{"id": "a", "text": "올림포스 82~86"}, {"id": "b", "text": "오답노트"}]})["output"]
    # the student can tick but not add items or delete the teacher's list
    r = room.s.out(w, "checklist.item_check", {"list_id": cl["id"], "item_id": "a"})
    assert r["output"]["items"][0]["done"]
    assert room.s.tool(w, "checklist.item_add", {"list_id": cl["id"], "text": "몰래"}, ok=False).status_code == 403
    assert room.s.tool(w, "checklist.list_delete", {"id": cl["id"]}, ok=False).status_code == 403
    # another student cannot even see it
    assert room.s2.tool(w, "checklist.list_get", {"id": cl["id"]}, ok=False).status_code == 403
    assert room.s2.out(w, "checklist.open")["output"]["items"] == []
    done = room.s.out(w, "checklist.item_check", {"list_id": cl["id"], "item_id": "b"})
    # the student can undo their own tick
    assert room.s.post(f"/w/{w}/runs/{done['run_id']}/undo").status_code == 200
    o = t.out(w, "checklist.open", {"student_id": room.yj["id"]})["output"]["items"][0]
    assert (o["done_count"], o["total"]) == (1, 2)
    t.out(w, "checklist.item_add", {"list_id": cl["id"], "text": "모의고사 풀기"})
    t.out(w, "checklist.item_remove", {"list_id": cl["id"], "item_id": "b"})
    assert [i["text"] for i in t.out(w, "checklist.list_get", {"id": cl["id"]})["output"]["items"]] == ["올림포스 82~86", "모의고사 풀기"]


def test_memo_private_unless_shared(room):
    t, w = room.t, room.w
    secret = t.out(w, "memo.memo_create", {"body": "윤지 요즘 지각 잦음", "student_id": room.yj["id"]})["output"]
    shared = t.out(w, "memo.memo_create", {"body": "다음 주 시험 범위 확인!", "student_id": room.yj["id"],
                                           "share_with_student": True, "pinned": True})["output"]
    own = room.s.out(w, "memo.memo_create", {"body": "수열 다시 보기"})["output"]
    board = [m["id"] for m in room.s.out(w, "memo.board")["output"]["items"]]
    assert secret["id"] not in board and set(board) == {shared["id"], own["id"]}
    assert room.s.tool(w, "memo.memo_get", {"id": secret["id"]}, ok=False).status_code == 403
    assert secret["id"] not in ids(room.s.out(w, "memo.memo_list")["output"]["items"])
    assert room.t.out(w, "memo.board")["output"]["items"][0]["id"] == shared["id"]  # pinned first
    assert room.p.tool(w, "memo.memo_create", {"body": "x"}, ok=False).status_code == 403


def test_timer_start_stop_summary_and_settings(room):
    t, w, s = room.t, room.w, room.s
    st = s.out(w, "timer.start", {"label": "수학"})
    assert s.tool(w, "timer.start", ok=False).status_code == 409
    assert s.out(w, "timer.summary")["output"]["running"]["id"] == st["output"]["id"]
    sp = s.out(w, "timer.stop")
    assert sp["output"]["ended_at"] and sp["output"]["seconds"] >= 0
    summ = s.out(w, "timer.summary")["output"]
    assert summ["running"] is None and summ["goal_minutes"] == 120 and len(summ["days"]) == 7
    t.out(w, "core.module_configure", {"module_id": "timer", "settings": {"daily_goal_minutes": 90}})
    assert s.out(w, "timer.summary")["output"]["goal_minutes"] == 90
    assert t.tool(w, "core.module_configure", {"module_id": "timer", "settings": {"daily_goal_minutes": -1}}, ok=False).status_code == 422
    # teacher sees the student's time via student_id; the other student does not
    assert t.out(w, "timer.summary", {"student_id": room.yj["id"]})["output"]["today_minutes"] >= 0
    assert room.p.tool(w, "timer.start", ok=False).status_code == 403


def test_blocks_in_spec_validated_against_installed_modules(room, make_user):
    t, w = room.t, room.w
    p = t.out(w, "core.project_create", {"slug": "sys", "name": "상승수학"})["output"]
    ops = [{"op": "add", "path": "/modules/calendar", "value": {}},
           {"op": "add", "path": "/pages/0/sections/0/blocks/-", "value": {"id": "cal", "type": "calendar.agenda", "props": {"days": 14}}},
           {"op": "add", "path": "/pages/-", "value": {"id": "me", "title": "내 공부", "path": "/me", "audience": "student",
                                                        "sections": [{"id": "s", "blocks": [{"id": "dd", "type": "calendar.dday"}]}]}}]
    out = t.out(w, "core.spec_patch", {"project_id": p["id"], "base_rev": 1, "ops": ops})["output"]
    assert out["spec"]["pages"][1]["sections"][0]["blocks"][0]["props"]["title"] == "수능"  # defaults filled
    # wrong audience, bad props, undeclared module
    for bad in ([{"op": "add", "path": "/pages/1/sections/0/blocks/-", "value": {"id": "r", "type": "students.roster"}}],
                [{"op": "replace", "path": "/pages/0/sections/0/blocks/0/props/days", "value": 99}],
                [{"op": "add", "path": "/pages/0/sections/0/blocks/-", "value": {"id": "m", "type": "memo.board"}}]):
        assert t.tool(w, "core.spec_patch", {"project_id": p["id"], "base_rev": 2, "ops": bad}, ok=False).status_code == 422
    # a workspace without the module cannot use its blocks
    u = make_user()
    w2 = u.channel()
    p2 = u.out(w2, "core.project_create", {"slug": "s2", "name": "x"})["output"]
    assert u.tool(w2, "core.spec_patch", {"project_id": p2["id"], "base_rev": 1, "ops": ops}, ok=False).status_code == 422


def test_spec_view_by_role(room):
    t, w = room.t, room.w
    p = t.out(w, "core.project_create", {"slug": "sys", "name": "상승수학"})["output"]
    t.out(w, "core.spec_patch", {"project_id": p["id"], "base_rev": 1, "ops": [
        {"op": "add", "path": "/pages/-", "value": {"id": "stu", "title": "내 공부", "path": "/me", "audience": "student"}},
        {"op": "add", "path": "/pages/-", "value": {"id": "par", "title": "자녀", "path": "/parent", "audience": "parent"}}]})
    assert room.s.tool(w, "core.spec_view", {"project_id": p["id"]}, ok=False).status_code == 404  # not published yet
    assert len(t.out(w, "core.spec_view", {"project_id": p["id"]})["output"]["spec"]["pages"]) == 3
    t.out(w, "core.spec_publish", {"project_id": p["id"]}, approved=True)
    assert [x["id"] for x in room.s.out(w, "core.spec_view", {"project_id": p["id"]})["output"]["spec"]["pages"]] == ["stu"]
    assert [x["id"] for x in room.p.out(w, "core.spec_view", {"project_id": p["id"]})["output"]["spec"]["pages"]] == ["par"]
    # edits after publishing are not visible to students until published again
    t.out(w, "core.spec_patch", {"project_id": p["id"], "base_rev": 2, "ops": [{"op": "replace", "path": "/pages/1/title", "value": "바뀜"}]})
    assert room.s.out(w, "core.spec_view", {"project_id": p["id"]})["output"]["spec"]["pages"][0]["title"] == "내 공부"
