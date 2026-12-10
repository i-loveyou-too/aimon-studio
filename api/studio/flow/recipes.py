"""Recipes: ready-made automations a teacher fills in with a form (or the agent fills in from a sentence).
They produce an ordinary spec.flows entry, so the node view, the AI and the form all edit the same thing."""

from __future__ import annotations

from typing import Any, Dict, List

from pydantic import BaseModel, Field

from ..modules.registry import ToolError
from .cron import describe

DAYS = "일월화수목금토"


class WeeklyReport(BaseModel):
    weekday: int = Field(default=0, ge=0, le=6, title="요일", description="0 일 · 1 월 · … · 6 토")
    hour: int = Field(default=21, ge=0, le=23, title="시")
    minute: int = Field(default=0, ge=0, le=59, title="분")
    publish: bool = Field(default=False, title="학부모 링크로 공유", description="공유 전에 승인을 받아요")


class PatchOnWrong(BaseModel):
    min_wrong: int = Field(default=3, ge=1, le=50, title="틀린 문항 수", description="이 개수 이상이면")


class WelcomeChecklist(BaseModel):
    title: str = Field(default="첫 주 할 일", max_length=60, title="체크리스트 이름")
    items: List[str] = Field(default=["교재 준비", "진단 학습지 풀기", "공부 타이머 써 보기"], min_length=1, max_length=20,
                             title="할 일")


class LowScoreMemo(BaseModel):
    below: int = Field(default=60, ge=1, le=100, title="기준 점수", description="이 점수 미만이면")


RECIPES: Dict[str, Dict[str, Any]] = {
    "weekly_report": {"title": "매주 리포트 만들기", "params": WeeklyReport, "modules": ["students", "report"],
                      "about": "정해진 요일·시간에 재원생마다 지난 7일 리포트를 만들어요."},
    "patch_on_wrong": {"title": "오답이 많으면 복습지 내주기", "params": PatchOnWrong, "modules": ["grade", "fix"],
                       "about": "채점이 끝났을 때 틀린 문항이 기준 이상이면 그 학생에게 PATCH 복습 학습지를 바로 내줘요."},
    "welcome_checklist": {"title": "새 학생 첫 주 할 일", "params": WelcomeChecklist, "modules": ["students", "checklist"],
                          "about": "학생을 등록하면 그 학생에게 첫 주 체크리스트를 만들어 줘요."},
    "low_score_memo": {"title": "점수가 낮으면 메모 남기기", "params": LowScoreMemo, "modules": ["grade", "memo"],
                       "about": "학습지 점수가 기준보다 낮으면 그 학생 앞으로 선생님 메모를 남겨요(상담 챙기기)."},
}


def build(recipe: str, params: Dict[str, Any], flow_id: str | None = None) -> Dict[str, Any]:
    if recipe not in RECIPES:
        raise ToolError(f"없는 레시피예요: {recipe}", code="not_found", status=404)
    R = RECIPES[recipe]
    p = R["params"].model_validate(params or {})
    fid = flow_id or recipe.replace("_", "-")
    if recipe == "weekly_report":
        cron = f"{p.minute} {p.hour} * * {p.weekday}"
        steps = [{"id": "s1", "tool": "report.build", "for_each": "students.active",
                  "input": {"student_id": "{{item.id}}", "start": "{{days_ago_6}}", "end": "{{today}}"}}]
        if p.publish:
            steps.append({"id": "s2", "tool": "report.publish", "for_each": "steps.s1.outputs", "input": {"id": "{{item.id}}"}})
        flow = {"id": fid, "name": f"{describe(cron)} 리포트", "enabled": True,
                "trigger": {"kind": "schedule", "cron": cron}, "steps": steps}
    elif recipe == "patch_on_wrong":
        flow = {"id": fid, "name": f"오답 {p.min_wrong}개 이상이면 복습지", "enabled": True,
                "trigger": {"kind": "event", "event": "grade.graded"},
                "steps": [{"id": "s1", "tool": "fix.make_paper", "when": f"len(event.wrong) >= {p.min_wrong}",
                           "input": {"student_id": "{{event.subject_id}}", "until": "{{days_later_365}}"}}]}
    elif recipe == "welcome_checklist":
        flow = {"id": fid, "name": f"새 학생 '{p.title}'", "enabled": True,
                "trigger": {"kind": "event", "event": "students.student_created"},
                "steps": [{"id": "s1", "tool": "checklist.list_create",
                           "input": {"student_id": "{{event.id}}", "title": p.title,
                                     "items": [{"id": f"i{i + 1}", "text": t} for i, t in enumerate(p.items)]}}]}
    else:  # low_score_memo
        flow = {"id": fid, "name": f"{p.below}점 미만이면 메모", "enabled": True,
                "trigger": {"kind": "event", "event": "grade.graded"},
                "steps": [{"id": "s1", "tool": "memo.memo_create", "when": f"event.score != null and event.score < {p.below}",
                           "input": {"student_id": "{{event.subject_id}}", "body": "학습지 {{event.score}}점 — 상담 챙기기 ({{today}})"}}]}
    return {"flow": flow, "modules": R["modules"], "title": R["title"]}


def catalog() -> List[Dict[str, Any]]:
    return [{"id": k, "title": v["title"], "about": v["about"], "modules": v["modules"],
             "params": v["params"].model_json_schema()} for k, v in RECIPES.items()]
