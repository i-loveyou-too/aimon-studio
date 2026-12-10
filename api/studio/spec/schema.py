"""The System Spec — one JSON document that the AI chat, the drag-and-drop editor and the flow editor all edit.

Shape (version 1):

    {
      "version": 1,
      "meta":   {"title": "상승수학", "description": ""},
      "theme":  {"accent": "#d33", "paper": "plain|grid|lined", "font": "sans|serif|hand"},
      "modules": {"calendar": {"settings": {...}}},          # modules this system uses
      "pages":  [{"id", "title", "path", "audience", "sections": [{"id", "layout", "blocks": [{"id","type","props"}]}]}],
      "flows":  [{"id", "name", "enabled", "trigger": {...}, "steps": [{"id","tool","input"}]}]
    }

Structural rules live here; rules that need the Module Registry (block types, tool names, props)
are checked in `validate.py`.
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
PATH = re.compile(r"^/[a-z0-9/_-]{0,80}$")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


class _M(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _id(v: str) -> str:
    if not ID.match(v):
        raise ValueError("id must be lowercase letters, digits, - or _ (max 40)")
    return v


class _IdM(_M):
    id: str

    @field_validator("id")
    @classmethod
    def _check_id(cls, v: str) -> str:
        return _id(v)


class Meta(_M):
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)


class Theme(_M):
    accent: str = "#d33b2c"  # 채점 펜 빨강
    paper: Literal["plain", "grid", "lined"] = "plain"
    font: Literal["sans", "serif", "hand"] = "sans"

    @field_validator("accent")
    @classmethod
    def _hex(cls, v: str) -> str:
        if not HEX.match(v):
            raise ValueError("accent must be #rrggbb")
        return v


class Block(_IdM):
    type: str  # "<module>.<block>"
    props: Dict[str, Any] = {}


class Section(_IdM):
    layout: Literal["one", "two", "grid"] = "one"
    blocks: List[Block] = []


class Page(_IdM):
    title: str = Field(min_length=1, max_length=60)
    path: str
    audience: Literal["teacher", "student", "parent", "public"] = "teacher"
    sections: List[Section] = []

    @field_validator("path")
    @classmethod
    def _path(cls, v: str) -> str:
        if not PATH.match(v):
            raise ValueError("path must look like /home or /student/today")
        return v


class Trigger(_M):
    kind: Literal["manual", "schedule", "event"]
    cron: Optional[str] = None  # schedule: "0 21 * * 0" (KST)
    event: Optional[str] = None  # event: "<module>.<event>"
    where: Dict[str, Any] = {}

    @model_validator(mode="after")
    def _need(self) -> "Trigger":
        if self.kind == "schedule" and not self.cron:
            raise ValueError("schedule trigger needs cron")
        if self.kind == "event" and not self.event:
            raise ValueError("event trigger needs event")
        return self


class Step(_IdM):
    tool: str
    input: Dict[str, Any] = {}
    when: Optional[str] = None  # simple condition, evaluated by the flow engine (phase 6)
    for_each: Optional[str] = None


class Flow(_IdM):
    name: str = Field(min_length=1, max_length=60)
    enabled: bool = False
    trigger: Trigger
    steps: List[Step] = []


class ModuleUse(_M):
    settings: Dict[str, Any] = {}


class Spec(_M):
    version: Literal[1] = 1
    meta: Meta
    theme: Theme = Theme()
    modules: Dict[str, ModuleUse] = {}
    pages: List[Page] = []
    flows: List[Flow] = []

    @model_validator(mode="after")
    def _unique(self) -> "Spec":
        def dup(xs: List[str], what: str) -> None:
            seen = set()
            for x in xs:
                if x in seen:
                    raise ValueError(f"duplicate {what}: {x}")
                seen.add(x)

        dup([p.id for p in self.pages], "page id")
        dup([p.path for p in self.pages], "page path")
        dup([s.id for p in self.pages for s in p.sections], "section id")
        dup([b.id for p in self.pages for s in p.sections for b in s.blocks], "block id")
        dup([f.id for f in self.flows], "flow id")
        for f in self.flows:
            dup([s.id for s in f.steps], f"step id in flow {f.id}")
        return self


def empty_spec(title: str) -> Dict[str, Any]:
    return Spec(meta=Meta(title=title), pages=[Page(id="home", title="홈", path="/", sections=[Section(id="main")])]).model_dump()
