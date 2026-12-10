"""Model-agnostic LLM fallback for the planner.

The model only *proposes* tool calls from the registry (structured JSON). It never writes code or SQL,
and its proposal goes through the same preview → approval → execute → verify path as everything else.
Enabled when STUDIO_LLM=anthropic and Anthropic credentials are available (ANTHROPIC_API_KEY or `ant auth login`).
"""

from __future__ import annotations

import json
import os
from typing import Any, Dict, List, Optional, Protocol

from ..modules.registry import ToolContext, registry
from .planner import Context, Plan, Planner, Step

SYSTEM = """너는 AIMON STUDIO의 실행 계획 작성기다. 강사·학생의 한국어 요청을 아래 '도구' 호출 목록으로 바꾼다.
규칙:
- 도구 목록에 있는 이름과 입력 스키마만 쓴다. 코드·SQL·HTML을 만들지 않는다.
- 화면(페이지·블록·테마) 변경은 core.spec_patch 하나에 RFC 6902 ops로 모은다. base_rev는 주어진 값을 그대로 쓴다.
- 블록을 넣을 모듈이 꺼져 있으면 먼저 core.module_install을 넣고, spec의 modules에도 추가한다.
- 학생은 주어진 명단의 id만 쓴다. 누군지 모호하면 steps를 비우고 summary에 무엇을 물어야 하는지 쓴다.
- 날짜·시간은 Asia/Seoul 기준 ISO 8601로 쓴다.
- 할 수 없는 요청이면 steps를 비우고 summary에 이유를 한 문장으로 쓴다.
- 각 step의 title은 사람이 읽을 짧은 한국어."""

SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "steps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"tool": {"type": "string"}, "input_json": {"type": "string"}, "title": {"type": "string"}},
                "required": ["tool", "input_json", "title"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["summary", "steps"],
    "additionalProperties": False,
}


class LLM(Protocol):
    def plan(self, ctx: ToolContext, text: str, c: Context) -> Plan: ...


def tool_catalog(role: str) -> List[Dict[str, Any]]:
    return [{"name": t.name, "risk": t.risk, "description": t.description, "input": t.input.model_json_schema()}
            for t in registry.tools.values() if role in t.roles and t.risk != "read"]


def context_blob(ctx: ToolContext, text: str, c: Context) -> str:
    pl = Planner(ctx, text, c)
    spec = pl.spec()
    return json.dumps({
        "now_kst": (c.now.isoformat() if c.now else None),
        "role": ctx.role,
        "project_id": str(c.project_id) if c.project_id else None,
        "page_id": c.page_id,
        "base_rev": pl._rev if spec else None,
        "spec": spec,
        "installed_modules": sorted(pl.installed),
        "students": pl.roster(),
        "blocks": {b.name: {"title": b.title, "audiences": sorted(b.audiences)} for b in registry.blocks.values()},
        "tools": tool_catalog(ctx.role),
    }, ensure_ascii=False, default=str)


def to_plan(text: str, raw: Dict[str, Any]) -> Plan:
    steps = []
    for s in raw.get("steps", []):
        if s.get("tool") not in registry.tools:
            continue
        try:
            inp = json.loads(s.get("input_json") or "{}")
        except json.JSONDecodeError:
            continue
        steps.append(Step(s["tool"], inp if isinstance(inp, dict) else {}, s.get("title") or s["tool"]))
    return Plan(text=text, understood=bool(steps), summary=raw.get("summary", ""), steps=steps, source="llm")


class AnthropicLLM:
    def __init__(self, model: Optional[str] = None):
        import anthropic

        self.client = anthropic.Anthropic()
        self.model = model or os.getenv("STUDIO_LLM_MODEL", "claude-opus-5-5")

    def plan(self, ctx: ToolContext, text: str, c: Context) -> Plan:
        resp = self.client.beta.messages.create(
            model=self.model,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "medium", "format": {"type": "json_schema", "schema": SCHEMA}},
            system=SYSTEM,
            messages=[{"role": "user", "content": f"<context>{context_blob(ctx, text, c)}</context>\n<request>{text}</request>"}],
        )
        if resp.stop_reason == "refusal":
            return Plan(text=text, understood=False, summary="AI가 이 요청을 처리하지 않았어요.", source="llm")
        body = next((b.text for b in resp.content if b.type == "text"), "{}")
        return to_plan(text, json.loads(body))


def default_llm() -> Optional[LLM]:
    if os.getenv("STUDIO_LLM", "").lower() != "anthropic":
        return None
    try:
        return AnthropicLLM()
    except Exception:
        return None
