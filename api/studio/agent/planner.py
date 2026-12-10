"""Request → plan. A plan is only tool calls (spec edits are `core.spec_patch` ops) — never code.

Rules first (fast, free, predictable); an LLM adapter is asked only when no rule matched.
Everything the plan does is then previewed by the real runtime before the person approves it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import select

from ..models import Project, SpecVersion
from ..modules import records as R
from ..modules.core import installed_modules
from ..modules.registry import ToolContext, registry
from ..tools.runtime import Call
from . import parse as P

# block keyword → block type (longest keywords first when matching)
BLOCK_WORDS = [
    ("수업 자료실", "class.recent"), ("판서", "class.recent"),
    ("학생 명단", "students.roster"), ("학생명단", "students.roster"), ("명단", "students.roster"),
    ("내 정보", "students.me_card"),
    ("이번 주 공부 시간", "timer.week"), ("공부 시간", "timer.week"), ("공부시간", "timer.week"),
    ("타이머", "timer.study"),
    ("디데이", "calendar.dday"), ("d-day", "calendar.dday"), ("D-day", "calendar.dday"), ("D-DAY", "calendar.dday"),
    ("달력", "calendar.month"), ("캘린더", "calendar.month"),
    ("다가오는 일정", "calendar.agenda"), ("일정", "calendar.agenda"),
    ("체크리스트", "checklist.today"), ("할 일", "checklist.today"), ("할일", "checklist.today"),
    ("메모", "memo.board"),
    ("문제은행 현황", "bank.stats"), ("문제은행", "bank.stats"),
    ("풀 과제", "solve.todo"), ("학습지 과제", "solve.todo"), ("최근 제출", "solve.recent"),
    ("오늘 복습", "fix.today"), ("오답 복습", "fix.today"),
    ("최근 리포트", "report.latest"), ("리포트", "report.latest"),
]
AUD_WORDS = {"학생": "student", "학부모": "parent", "부모": "parent", "강사": "teacher", "선생": "teacher", "관리": "teacher", "공개": "public", "홍보": "public"}
DEFAULT_BLOCKS = {
    "student": ["checklist.today", "calendar.agenda", "timer.study", "calendar.dday"],
    "parent": ["students.me_card", "calendar.agenda", "timer.week"],
    "teacher": ["students.roster", "calendar.month", "checklist.today", "memo.board"],
    "public": ["calendar.dday"],
}
AUD_KO = {"student": "학생", "parent": "학부모", "teacher": "강사", "public": "공개"}
MODULE_WORDS = {"학생": "students", "캘린더": "calendar", "달력": "calendar", "일정": "calendar", "체크리스트": "checklist",
                "메모": "memo", "타이머": "timer", "문제은행": "bank", "학습지": "paper", "채점": "grade", "풀이": "solve",
                "오답": "fix", "복습": "fix", "리포트": "report", "판서": "class", "수업 자료": "class", "CLASS": "class"}

ADD = re.compile(r"추가|넣어|넣고|붙여|달아|만들어|보여\s*줘|놔|두고|둬")
REMOVE = re.compile(r"빼|삭제|지워|없애|치워")


@dataclass
class Step:
    tool: str
    input: Dict[str, Any]
    title: str


@dataclass
class Plan:
    text: str
    understood: bool
    summary: str
    steps: List[Step] = field(default_factory=list)
    questions: List[Dict[str, Any]] = field(default_factory=list)
    source: str = "rules"  # rules | llm

    def calls(self) -> List[Call]:
        return [Call(s.tool, s.input) for s in self.steps]


@dataclass
class Context:
    project_id: Optional[UUID] = None
    page_id: Optional[str] = None
    now: Optional[datetime] = None


# ---------------------------------------------------------------- helpers


class Planner:
    def __init__(self, ctx: ToolContext, text: str, c: Context):
        self.ctx, self.text, self.c = ctx, text.strip(), c
        self.steps: List[Step] = []
        self.questions: List[Dict[str, Any]] = []
        self.notes: List[str] = []
        self.installed = set(installed_modules(ctx)) | set(registry.core_ids())
        self.to_install: List[str] = []
        self._spec: Optional[Dict[str, Any]] = None
        self._rev = 0
        self.ops: List[Dict[str, Any]] = []
        self.op_msgs: List[str] = []

    # modules ----------------------------------------------------
    def need_module(self, mid: str) -> None:
        m = registry.modules[mid]
        for d in m.depends_on:
            self.need_module(d)
        if mid not in self.installed and mid not in self.to_install:
            self.to_install.append(mid)
            self.steps.append(Step("core.module_install", {"module_id": mid}, f"{m.title} 모듈 켜기"))

    # spec -------------------------------------------------------
    def spec(self) -> Optional[Dict[str, Any]]:
        if self._spec is None and self.c.project_id:
            p = self.ctx.db.get(Project, self.c.project_id)
            if p is None or p.workspace_id != self.ctx.workspace_id:
                return None
            v = self.ctx.db.execute(select(SpecVersion).where(SpecVersion.project_id == p.id, SpecVersion.rev == p.current_rev)).scalar_one()
            import copy

            self._spec, self._rev = copy.deepcopy(v.spec), p.current_rev
        return self._spec

    def op(self, op: Dict[str, Any], msg: str) -> None:
        """Record a JSON Patch op and apply it to the working copy so later ops see it."""
        from ..spec.patch import apply_patch

        self._spec = apply_patch(self._spec, [op])
        self.ops.append(op)
        self.op_msgs.append(msg)

    def ensure_module_in_spec(self, mid: str) -> None:
        self.need_module(mid)
        s = self.spec()
        if mid != "core" and mid not in s["modules"]:
            self.op({"op": "add", "path": f"/modules/{mid}", "value": {"settings": {}}}, f"{registry.modules[mid].title} 사용")

    def ids(self) -> set:
        s = self.spec()
        out = {p["id"] for p in s["pages"]}
        for p in s["pages"]:
            for sec in p["sections"]:
                out.add(sec["id"])
                out |= {b["id"] for b in sec["blocks"]}
        return out

    def uid(self, prefix: str) -> str:
        taken = self.ids()
        i = 1
        while f"{prefix}{i}" in taken:
            i += 1
        return f"{prefix}{i}"

    def target_page(self, aud: Optional[str]) -> int:
        s = self.spec()
        if aud:
            for i, p in enumerate(s["pages"]):
                if p["audience"] == aud:
                    return i
        if self.c.page_id:
            for i, p in enumerate(s["pages"]):
                if p["id"] == self.c.page_id:
                    return i
        return 0

    def add_block(self, pi: int, btype: str) -> None:
        s = self.spec()
        page = s["pages"][pi]
        bd = registry.blocks[btype]
        if page["audience"] not in bd.audiences:
            self.notes.append(f"'{bd.title}'은(는) {AUD_KO[page['audience']]} 화면에 둘 수 없어서 뺐어요.")
            return
        self.ensure_module_in_spec(bd.module)
        if not page["sections"]:
            self.op({"op": "add", "path": f"/pages/{pi}/sections/-", "value": {"id": self.uid("sec-"), "layout": "one", "blocks": []}}, "섹션 추가")
        si = len(s["pages"][pi]["sections"]) - 1
        bid = self.uid(btype.split(".")[1].replace("_", "-")[:12] + "-")
        self.op({"op": "add", "path": f"/pages/{pi}/sections/{si}/blocks/-", "value": {"id": bid, "type": btype, "props": {}}},
                f"'{page['title']}'에 {bd.title} 추가")

    def roster(self) -> List[dict]:
        if "students" not in self.installed:
            return []
        return [{"id": str(r.id), "name": r.data["name"]} for r in R.listing(self.ctx, "students", "student")]

    def one_student(self) -> Optional[dict]:
        roster = self.roster()
        amb = P.given_name_ambiguous(self.text, roster)
        if amb:
            self.questions.append({"kind": "student", "message": "어느 학생인가요?",
                                   "options": [{"id": s["id"], "name": s["name"]} for s in amb[0]]})
            return None
        found = P.find_students(self.text, roster)
        return found[0][0] if found else None

    def block_types(self) -> List[str]:
        """Block types named in the text, in the order they are mentioned (longest keyword wins)."""
        hits, rest = [], self.text
        for w, t in BLOCK_WORDS:
            for m in re.finditer(re.escape(w), rest, flags=re.I):
                hits.append((m.start(), t))
            rest = re.sub(re.escape(w), lambda m: " " * len(m.group(0)), rest, flags=re.I)
        out: List[str] = []
        for _, t in sorted(hits):
            if t not in out:
                out.append(t)
        return out

    # ------------------------------------------------------------ rules
    def plan(self) -> Plan:
        t = self.text
        for rule in (self.r_module, self.r_coach, self.r_flow, self.r_status, self.r_student_add, self.r_fix_paper, self.r_report, self.r_assign,
                     self.r_event_move, self.r_event_add,
                     self.r_checklist, self.r_memo, self.r_timer_goal, self.r_theme, self.r_title, self.r_page, self.r_block):
            if rule(t):
                break
        if self.ops:
            ops = self.ops
            msg = summarize_ops(self.op_msgs)
            self.steps.append(Step("core.spec_patch", {"project_id": str(self.c.project_id), "base_rev": self._rev, "ops": ops, "message": f"AI: {msg}"},
                                   f"화면 고치기 — {msg}"))
        ok = bool(self.steps) or bool(self.questions)
        summary = " → ".join(s.title for s in self.steps) if self.steps else ("" if ok else "무슨 일인지 아직 이해하지 못했어요.")
        if self.notes:
            summary = (summary + " · " if summary else "") + " ".join(self.notes)
        return Plan(text=t, understood=ok, summary=summary, steps=self.steps, questions=self.questions)

    def r_module(self, t: str) -> bool:
        m = re.search(r"(\S+?)\s*(?:모듈|기능)\s*(?:을|를)?\s*(켜|꺼|끄|설치|추가|제거)", t)
        if not m:
            return False
        mid = next((v for k, v in MODULE_WORDS.items() if k in m.group(1)), None)
        if mid is None:
            return False
        if m.group(2) in ("꺼", "끄", "제거"):
            self.steps.append(Step("core.module_uninstall", {"module_id": mid}, f"{registry.modules[mid].title} 모듈 끄기"))
        else:
            self.need_module(mid)
            if not self.steps:
                self.notes.append(f"{registry.modules[mid].title} 모듈은 이미 켜져 있어요.")
        return True

    def r_status(self, t: str) -> bool:
        m = re.search(r"휴원|퇴원|복귀|재원", t)
        if not m or "학생 추가" in t:
            return False
        s = self.one_student()
        if s is None:
            return bool(self.questions)
        to = {"휴원": "paused", "퇴원": "left", "복귀": "active", "재원": "active"}[m.group(0)]
        self.steps.append(Step("students.set_status", {"id": s["id"], "status": to, "reason": t[:200]}, f"{s['name']} {m.group(0)} 처리"))
        return True

    def r_student_add(self, t: str) -> bool:
        m = re.search(r"([가-힣]{2,4})\s*(?:학생)?\s*(?:을|를)?\s*(?:학생으로\s*)?(?:추가|등록)", t)
        if not m or not re.search(r"학생", t) or re.search(r"명단|페이지|화면|블록", t):
            return False
        name = m.group(1)
        if name in ("학생", "새로", "신규"):
            return False
        grade = re.search(r"(고[123]|중[123]|초[1-6]|N수|재수)", t)
        school = re.search(r"([가-힣]+(?:고|중|여고|고등학교|중학교))(?:\s|$|에|,)", t.replace(grade.group(0) if grade else "", ""))
        self.need_module("students")
        data = {"name": name}
        if grade:
            data["grade"] = grade.group(1)
        if school and school.group(1) != name:
            data["school"] = school.group(1)
        self.steps.append(Step("students.student_create", data, f"{name} 학생 등록"))
        return True

    # PERSONAL AI -----------------------------------------------
    def r_coach(self, t: str) -> bool:
        m = re.match(r"^\s*(?:기억해\s*(?:줘|둬|두어|놔)?|잊지\s*마)\s*[:：]?\s*(.+)$", t, re.S) or \
            re.search(r"^(.+?)\s*(?:라고|이라고)\s*기억해", t, re.S)
        if m:
            body = m.group(1).strip()
            self.need_module("coach")
            data: Dict[str, Any] = {"body": body[:2000]}
            s = self.one_student()
            if s is None and self.questions:
                return True
            if s:
                data["student_id"] = s["id"]
            today = self._today()
            if re.search(r"이번\s*주", body):
                data["expires"] = (today + timedelta(days=6 - today.weekday())).isoformat()
            elif re.search(r"오늘", body):
                data["expires"] = today.isoformat()
            else:
                d = P.parse_date(body, self.c.now) if re.search(r"까지", body) else None
                if d:
                    data["expires"] = d.isoformat()
            self.steps.append(Step("coach.note_create", data, "기억해 두기" + (f" (~{data['expires'][5:].replace('-', '/')})" if data.get("expires") else "")))
            return True
        if re.search(r"오늘.*(?:뭐\s*해|뭐\s*하|할\s*일\s*(?:알려|뭐)|챙길|챙겨야|계획)|(?:뭐부터|무엇부터)\s*(?:해|할)", t) and \
                not re.search(r"페이지|화면|블록|추가|만들어", t):
            self.need_module("coach")
            s = self.one_student() if self.ctx.role in ("owner", "teacher", "assistant") else None
            self.steps.append(Step("coach.today", {"student_id": s["id"]} if s else {}, f"{s['name'] + ' ' if s else ''}오늘 할 일 정리"))
            return True
        if re.search(r"(?:살펴|둘러|점검)\s*봐|제안\s*해", t):
            self.need_module("coach")
            self.steps.append(Step("coach.suggest_scan", {}, "반 전체 살펴보고 제안 만들기"))
            return True
        return False

    # FLOW ------------------------------------------------------
    def r_flow(self, t: str) -> bool:
        """Automations: "매주 일요일 밤 9시에 리포트 만들어줘", "오답 3개 이상이면 복습지 자동으로 내줘",
        "새 학생 오면 첫 주 할 일 만들어줘", "60점 미만이면 메모 남겨줘"."""
        from ..flow import recipes

        auto = re.search(r"매주|매일|자동|마다|(?:하|되|이|오)면\b|면\s", t)
        if not auto:
            return False
        recipe, params = None, {}
        if "리포트" in t and re.search(r"매주|매일|마다", t):
            recipe = "weekly_report"
            wd = re.search(r"([일월화수목금토])요일", t)
            params["weekday"] = "일월화수목금토".index(wd.group(1)) if wd else 0
            tm = P.parse_time(t)
            if tm:
                params["hour"], params["minute"] = tm.hour, tm.minute
            params["publish"] = bool(re.search(r"공유|보내|발송", t))
        elif re.search(r"오답|틀린|틀리", t) and re.search(r"이상|넘|많", t) and re.search(r"복습|PATCH|패치", t, re.I):
            recipe = "patch_on_wrong"
            n = re.search(r"(\d+)\s*(?:개|문항|문제)", t)
            params["min_wrong"] = int(n.group(1)) if n else 3
        elif re.search(r"(\d+)\s*점\s*(?:미만|이하|보다\s*낮|안\s*되)", t) and "메모" in t:
            recipe = "low_score_memo"
            params["below"] = int(re.search(r"(\d+)\s*점", t).group(1)) + (1 if "이하" in t else 0)
        elif re.search(r"새\s*학생|학생\s*(?:등록|추가|오)", t) and re.search(r"할\s*일|체크리스트", t):
            recipe = "welcome_checklist"
            m = re.search(r"[:：]\s*(.+)$", t)
            if m:
                items = [x for x in P.split_items(re.sub(r"\s*(?:만들어|넣어|줘).*$", "", m.group(1))) if len(x) > 1]
                if items:
                    params["items"] = items[:20]
        if recipe is None:
            return False
        if self.spec() is None:
            self.notes.append("자동화는 프로젝트 편집기에서 말해 주세요(자동화는 프로젝트 명세에 저장돼요).")
            return True
        existing = {f["id"] for f in self.spec().get("flows", [])}
        fid = base = recipe.replace("_", "-")
        n = 2
        while fid in existing:
            fid, n = f"{base}-{n}", n + 1
        b = recipes.build(recipe, params, fid)
        for m in b["modules"]:
            self.ensure_module_in_spec(m)
        self.op({"op": "add", "path": "/flows/-", "value": b["flow"]}, f"자동화 '{b['flow']['name']}'")
        return True

    # EDUCATION -------------------------------------------------
    def _today(self) -> date:
        from zoneinfo import ZoneInfo

        return (self.c.now or datetime.now(ZoneInfo("Asia/Seoul"))).astimezone(ZoneInfo("Asia/Seoul")).date()

    def r_fix_paper(self, t: str) -> bool:
        if not re.search(r"오답|복습|PATCH|패치", t, re.I) or not re.search(r"학습지|내줘|내주|만들어|뽑아", t) \
                or re.search(r"페이지|화면|블록|모듈|기능", t):
            return False
        s = self.one_student()
        if s is None:
            if not self.questions:
                self.notes.append("어느 학생의 오답 복습지인지 이름을 넣어 주세요.")
            return True
        self.need_module("fix")
        until = P.parse_date(t, self.c.now) if re.search(r"까지", t) else None
        data: Dict[str, Any] = {"student_id": s["id"], "until": (until or self._today() + timedelta(days=365)).isoformat()}
        due = P.parse_date(re.sub(r".*?까지", "", t), self.c.now) if until else P.parse_date(t, self.c.now)
        if due:
            data["due"] = due.isoformat()
        self.steps.append(Step("fix.make_paper", data, f"{s['name']} 오답 복습 학습지(PATCH) 만들어 내주기"))
        return True

    def period(self, t: str):
        today = self._today()
        mon = today - timedelta(days=today.weekday())
        if "지난주" in t or "지난 주" in t:
            return mon - timedelta(days=7), mon - timedelta(days=1)
        if "이번 주" in t or "이번주" in t:
            return mon, today
        if "지난달" in t or "지난 달" in t:
            first = today.replace(day=1)
            prev_end = first - timedelta(days=1)
            return prev_end.replace(day=1), prev_end
        if "이번 달" in t or "이번달" in t:
            return today.replace(day=1), today
        m = re.search(r"(\d+)\s*(주|일)", t)
        if m:
            n = int(m.group(1)) * (7 if m.group(2) == "주" else 1)
            return today - timedelta(days=n - 1), today
        return today - timedelta(days=6), today

    def r_report(self, t: str) -> bool:
        if "리포트" not in t or not re.search(r"만들|작성|뽑|써|정리", t) or re.search(r"페이지|화면|블록|모듈|기능", t):
            return False
        roster = self.roster()
        found = [x[0] for x in P.find_students(t, roster)]
        if not found and re.search(r"전체|모두|다\b|학생들", t):
            found = [r for r in roster]
        if not found:
            if P.given_name_ambiguous(t, roster):
                self.one_student()
            else:
                self.notes.append("누구의 리포트인지 이름을 넣어 주세요.")
            return True
        self.need_module("report")
        start, end = self.period(t)
        for s in found:
            self.steps.append(Step("report.build", {"student_id": s["id"], "start": start.isoformat(), "end": end.isoformat()},
                                   f"{s['name']} {start:%m/%d}~{end:%m/%d} 리포트 만들기"))
        return True

    def r_assign(self, t: str) -> bool:
        if not re.search(r"내줘|내주|배포|숙제로|과제로", t) or "paper" not in self.installed:
            return False
        papers = sorted(R.listing(self.ctx, "paper", "paper", limit=2000), key=lambda r: -len(r.data.get("title", "")))
        paper = next((p for p in papers if p.data.get("title") and p.data["title"].replace(" ", "") in t.replace(" ", "")), None)
        if paper is None:
            return False
        roster = self.roster()
        found = [x[0] for x in P.find_students(t, roster)]
        if not found and re.search(r"전체|모두|다\b|학생들", t):
            found = roster
        if not found:
            self.notes.append("누구에게 내줄지 이름을 넣어 주세요.")
            return True
        self.need_module("solve")
        data: Dict[str, Any] = {"paper_id": str(paper.id), "student_ids": [s["id"] for s in found]}
        due = P.parse_date(t.replace(paper.data["title"], ""), self.c.now)
        if due:
            data["due"] = due.isoformat()
        names = ", ".join(s["name"] for s in found)
        self.steps.append(Step("solve.assign", data, f"'{paper.data['title']}'을(를) {names}에게 내주기"))
        return True

    def _event_kind(self, t: str) -> str:
        if re.search(r"시험|모의고사|모고|평가", t):
            return "exam"
        if re.search(r"마감|제출", t):
            return "deadline"
        if re.search(r"수업|보강|클리닉|과외", t):
            return "lesson"
        return "other"

    def r_event_move(self, t: str) -> bool:
        if not re.search(r"옮겨|옮기|변경|미뤄|당겨|바꿔", t) or not re.search(r"수업|일정|시험|보강", t):
            return False
        when = P.parse_datetime(re.split(r"에서|→|->", t)[-1], self.c.now)
        if when is None:
            return False
        s = self.one_student()
        if s is None and self.questions:
            return True
        now = self.c.now or datetime.now(P.KST)
        kind = self._event_kind(t)
        evs = [r for r in R.listing(self.ctx, "calendar", "event", subject_id=UUID(s["id"]) if s else None, limit=2000)
               if r.data.get("kind") == kind or kind == "other"] if "calendar" in self.installed else []
        upcoming = sorted([r for r in evs if datetime.fromisoformat(r.data["starts_at"]) >= now - timedelta(hours=3)],
                          key=lambda r: r.data["starts_at"])
        if not upcoming:
            self.notes.append("옮길 일정을 찾지 못했어요.")
            return True
        ev = upcoming[0]
        self.steps.append(Step("calendar.event_move", {"id": str(ev.id), "starts_at": when.isoformat()},
                               f"'{ev.data['title']}' → {when.month}/{when.day} {when.hour:02d}:{when.minute:02d}"))
        return True

    def r_event_add(self, t: str) -> bool:
        if not re.search(r"수업|시험|모의고사|보강|일정|마감|상담|클리닉", t):
            return False
        if re.search(r"페이지|화면|블록|달력|캘린더", t) and not re.search(r"\d\s*시|오늘|내일|모레|요일|\d+\s*월|\d+/\d+", t):
            return False
        when = P.parse_datetime(t, self.c.now)
        if when is None:
            return False
        s = self.one_student()
        if s is None and self.questions:
            return True
        self.need_module("calendar")
        kind = self._event_kind(t)
        word = re.search(r"(모의고사|시험|보강|클리닉|상담|수업|마감)", t)
        title = f"{s['name'][-2:] if s else ''} {word.group(1) if word else '일정'}".strip()
        data: Dict[str, Any] = {"title": title, "kind": kind, "starts_at": when.isoformat()}
        mins = P.parse_duration_minutes(t) or (120 if kind == "lesson" else None)
        if mins and P.parse_time(t):
            data["ends_at"] = (when + timedelta(minutes=mins)).isoformat()
        if not P.parse_time(t):
            data["all_day"] = True
        if s:
            data["student_id"] = s["id"]
        self.steps.append(Step("calendar.event_create", data, f"일정 '{title}' {when.month}/{when.day}"
                                                              + (f" {when.hour:02d}:{when.minute:02d}" if P.parse_time(t) else "")))
        return True

    def r_checklist(self, t: str) -> bool:
        m = re.search(r"(체크리스트|숙제|할\s*일|과제)\s*[:：]?\s*(.*)$", t)
        if not m or re.search(r"페이지|화면|블록", t):
            return False
        body = m.group(2)
        body = re.sub(r"\s*(?:만들어|추가해|내줘|줘|등록).*$", "", body)
        items = [x for x in P.split_items(body) if len(x) > 1]
        if not items:
            return False
        s = self.one_student()
        if s is None and self.questions:
            return True
        self.need_module("checklist")
        due = P.parse_date(t, self.c.now)
        data: Dict[str, Any] = {"title": f"{s['name'][-2:] + ' ' if s else ''}{m.group(1).replace(' ', '')}",
                                "items": [{"id": f"i{i + 1}", "text": x[:200]} for i, x in enumerate(items)]}
        if s:
            data["student_id"] = s["id"]
        if due:
            data["due"] = due.isoformat()
        self.steps.append(Step("checklist.list_create", data, f"체크리스트 '{data['title']}' ({len(items)}개)"))
        return True

    def r_memo(self, t: str) -> bool:
        m = re.match(r"^\s*메모\s*[:：]\s*(.+)$", t, re.S) or re.search(r"(.+?)\s*(?:라고|이라고)\s*메모", t)
        if not m:
            return False
        s = self.one_student()
        self.need_module("memo")
        data: Dict[str, Any] = {"body": m.group(1).strip()[:10000]}
        if s:
            data["student_id"] = s["id"]
        self.steps.append(Step("memo.memo_create", data, "메모 남기기"))
        return True

    def r_timer_goal(self, t: str) -> bool:
        m = re.search(r"(?:목표|하루)\s*(?:공부\s*)?(?:시간)?\s*(?:을|를)?\s*(\d+)\s*(시간|분)", t)
        if not m or "타이머" not in t and "공부" not in t:
            return False
        mins = int(m.group(1)) * (60 if m.group(2) == "시간" else 1)
        self.need_module("timer")
        self.steps.append(Step("core.module_configure", {"module_id": "timer", "settings": {"daily_goal_minutes": mins}},
                               f"하루 목표 공부 시간 {mins}분"))
        return True

    def r_theme(self, t: str) -> bool:
        if not self.c.project_id or self.spec() is None:
            return False
        hit = False
        if re.search(r"모눈", t):
            self.op({"op": "replace", "path": "/theme/paper", "value": "grid"}, "모눈 종이"); hit = True
        elif re.search(r"줄\s*(?:종이|노트)|줄노트", t):
            self.op({"op": "replace", "path": "/theme/paper", "value": "lined"}, "줄 종이"); hit = True
        elif re.search(r"흰\s*종이|기본\s*종이", t):
            self.op({"op": "replace", "path": "/theme/paper", "value": "plain"}, "흰 종이"); hit = True
        if re.search(r"손글씨", t):
            self.op({"op": "replace", "path": "/theme/font", "value": "hand"}, "손글씨 글꼴"); hit = True
        elif re.search(r"명조", t):
            self.op({"op": "replace", "path": "/theme/font", "value": "serif"}, "명조 글꼴"); hit = True
        elif re.search(r"고딕", t):
            self.op({"op": "replace", "path": "/theme/font", "value": "sans"}, "고딕 글꼴"); hit = True
        if re.search(r"색|컬러|펜", t):
            c = P.find_color(t)
            if c:
                self.op({"op": "replace", "path": "/theme/accent", "value": c}, f"펜 색 {c}"); hit = True
        return hit

    def r_title(self, t: str) -> bool:
        m = re.search(r"(?:제목|이름)\s*(?:을|를)?\s*['\"“]?(.+?)['\"”]?\s*(?:으로|로)\s*(?:바꿔|변경|해)", t)
        if not m or not self.c.project_id or self.spec() is None:
            return False
        self.op({"op": "replace", "path": "/meta/title", "value": m.group(1).strip()[:80]}, f"제목 '{m.group(1).strip()}'")
        return True

    def r_page(self, t: str) -> bool:
        if not re.search(r"페이지|화면", t) or not ADD.search(t) or not self.c.project_id or self.spec() is None:
            return False
        aud = next((v for k, v in AUD_WORDS.items() if k in t.split("페이지")[0].split("화면")[0]), None) or "teacher"
        s = self.spec()
        paths = {p["path"] for p in s["pages"]}
        path, i = f"/{aud}", 2
        while path in paths:
            path, i = f"/{aud}-{i}", i + 1
        m = re.search(r"['\"“]([^'\"”]+)['\"”]", t)
        title = m.group(1)[:60] if m else f"{AUD_KO[aud]} 화면"
        pid = self.uid("page-")
        self.op({"op": "add", "path": "/pages/-", "value": {"id": pid, "title": title, "path": path, "audience": aud,
                                                              "sections": [{"id": self.uid("sec-"), "layout": "one", "blocks": []}]}},
                f"'{title}' 페이지 추가")
        pi = len(self.spec()["pages"]) - 1
        for bt in (self.block_types() or DEFAULT_BLOCKS[aud]):
            self.add_block(pi, bt)
        return True

    def r_block(self, t: str) -> bool:
        if not self.c.project_id or self.spec() is None:
            return False
        types = self.block_types()
        if not types:
            return False
        aud = next((v for k, v in AUD_WORDS.items() if re.search(k + r"\s*(?:용|화면|페이지)", t)), None)
        pi = self.target_page(aud)
        if REMOVE.search(t):
            s = self.spec()
            for si in reversed(range(len(s["pages"][pi]["sections"]))):
                blocks = s["pages"][pi]["sections"][si]["blocks"]
                for bi in reversed(range(len(blocks))):
                    if blocks[bi]["type"] in types:
                        self.op({"op": "remove", "path": f"/pages/{pi}/sections/{si}/blocks/{bi}"},
                                f"{registry.blocks[blocks[bi]['type']].title} 빼기")
            if not self.ops:
                self.notes.append("뺄 블록이 그 화면에 없어요.")
            return True
        if ADD.search(t):
            for bt in types:
                self.add_block(pi, bt)
            return True
        return False


def summarize_ops(msgs: List[str]) -> str:
    """"'학생 화면'에 할 일 추가", "'학생 화면'에 D-day 추가" → "'학생 화면'에 할 일·D-day 추가"; module/section bookkeeping hidden."""
    out: List[str] = []
    grouped: Dict[str, List[str]] = {}
    for m in msgs:
        if m.endswith(" 사용") or m == "섹션 추가":
            continue
        g = re.match(r"^(.+?)에 (.+) 추가$", m)
        if g:
            if g.group(1) not in grouped:
                grouped[g.group(1)] = []
                out.append("\0" + g.group(1))
            grouped[g.group(1)].append(g.group(2))
        elif m not in out:
            out.append(m)
    text = ", ".join(f"{x[1:]}에 {'·'.join(grouped[x[1:]])} 추가" if x.startswith("\0") else x for x in out)
    return text[:280] or "화면 수정"


def make_plan(ctx: ToolContext, text: str, c: Context, llm=None) -> Plan:
    p = Planner(ctx, text, c).plan()
    if p.understood or llm is None:
        return p
    try:
        return llm.plan(ctx, text, c)
    except Exception as e:  # the model is optional: never fail the request because of it
        p.summary = f"규칙으로 이해하지 못했고 AI 연결에도 실패했어요: {str(e)[:120]}"
        return p
