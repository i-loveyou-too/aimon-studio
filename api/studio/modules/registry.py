"""Module Registry — every feature is a module that declares tools (actions), blocks (screens),
events (for flows) and a settings schema. The UI, the agent and flows only ever call tools.

A tool is the unit the AI may execute: typed input, a risk level, the roles allowed to call it,
a post-condition check and (for reversible tools) an undo call.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Dict, FrozenSet, List, Literal, Optional, Type
from uuid import UUID

from pydantic import BaseModel
from sqlalchemy.orm import Session

Risk = Literal["read", "reversible", "irreversible"]
Role = Literal["owner", "teacher", "assistant", "student", "parent"]
Via = Literal["ui", "agent", "flow", "api", "system"]

ROLES: tuple = ("owner", "teacher", "assistant", "student", "parent")
STAFF: FrozenSet[str] = frozenset({"owner", "teacher"})
STAFF_ASSIST: FrozenSet[str] = frozenset({"owner", "teacher", "assistant"})
ALL: FrozenSet[str] = frozenset(ROLES)


@dataclass
class ToolContext:
    db: Session
    workspace_id: UUID
    actor_id: Optional[UUID]
    role: str
    via: str = "ui"
    dry_run: bool = False  # preview: everything is rolled back; tools with outside effects must skip them
    run_id: Optional[UUID] = None
    events: List[Dict[str, Any]] = field(default_factory=list)  # emitted by tools, consumed by FLOW
    flow_depth: int = 0  # >0 inside an automation; events stop starting flows past MAX_DEPTH

    def emit(self, name: str, **payload: Any) -> None:
        self.events.append({"event": name, "payload": payload})


@dataclass
class ToolResult:
    output: Dict[str, Any]
    summary: str = ""  # one Korean sentence: what happened / would happen
    undo: Optional[Dict[str, Any]] = None  # {"tool": name, "input": {...}}


class ToolError(Exception):
    """A tool refused (bad input for the current data). Message is shown to the user."""

    def __init__(self, message: str, code: str = "tool_error", status: int = 400):
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass
class Tool:
    name: str
    title: str
    description: str
    input: Type[BaseModel]
    risk: Risk
    roles: FrozenSet[str]
    run: Callable[[ToolContext, Any], ToolResult]
    verify: Optional[Callable[[ToolContext, Any, ToolResult], Optional[str]]] = None
    flow: bool = True  # may be used as a flow step
    module: str = ""

    def manifest(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "risk": self.risk,
            "roles": sorted(self.roles),
            "flow": self.flow,
            "input_schema": self.input.model_json_schema(),
        }


@dataclass
class BlockDef:
    name: str  # "<module>.<block>"
    title: str
    audiences: FrozenSet[str]
    props: Type[BaseModel]
    data_tool: Optional[str] = None  # read tool that feeds this block
    module: str = ""

    def manifest(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "title": self.title,
            "audiences": sorted(self.audiences),
            "data_tool": self.data_tool,
            "props_schema": self.props.model_json_schema(),
        }


class NoSettings(BaseModel):
    pass


@dataclass
class Module:
    id: str
    version: str
    title: str
    description: str
    core: bool = False  # always installed, cannot be removed
    depends_on: List[str] = field(default_factory=list)
    settings: Type[BaseModel] = NoSettings
    tools: List[Tool] = field(default_factory=list)
    blocks: List[BlockDef] = field(default_factory=list)
    events: List[str] = field(default_factory=list)
    # built-in reactions to events (run like flows: via="flow", channel owner, only when the module is installed)
    listeners: Dict[str, Callable[["ToolContext", Dict[str, Any]], None]] = field(default_factory=dict)

    def manifest(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "version": self.version,
            "title": self.title,
            "description": self.description,
            "core": self.core,
            "depends_on": self.depends_on,
            "settings_schema": self.settings.model_json_schema(),
            "tools": [t.manifest() for t in self.tools],
            "blocks": [b.manifest() for b in self.blocks],
            "events": self.events,
        }


class Registry:
    def __init__(self) -> None:
        self.modules: Dict[str, Module] = {}
        self.tools: Dict[str, Tool] = {}
        self.blocks: Dict[str, BlockDef] = {}

    def register(self, m: Module) -> Module:
        if m.id in self.modules:
            raise ValueError(f"module {m.id} registered twice")
        for d in m.depends_on:
            if d not in self.modules:
                raise ValueError(f"module {m.id} depends on unknown module {d}")
        for t in m.tools:
            if not t.name.startswith(m.id + "."):
                raise ValueError(f"tool {t.name} must start with {m.id}.")
            if t.name in self.tools:
                raise ValueError(f"tool {t.name} registered twice")
            t.module = m.id
            self.tools[t.name] = t
        for b in m.blocks:
            if not b.name.startswith(m.id + "."):
                raise ValueError(f"block {b.name} must start with {m.id}.")
            if b.data_tool and b.data_tool not in self.tools:
                raise ValueError(f"block {b.name} data tool {b.data_tool} unknown")
            b.module = m.id
            self.blocks[b.name] = b
        for e in m.events:
            if not e.startswith(m.id + "."):
                raise ValueError(f"event {e} must start with {m.id}.")
        self.modules[m.id] = m
        return m

    def tool(self, name: str) -> Tool:
        t = self.tools.get(name)
        if t is None:
            raise ToolError(f"없는 도구예요: {name}", code="unknown_tool", status=404)
        return t

    def events(self) -> List[str]:
        return [e for m in self.modules.values() for e in m.events]

    def core_ids(self) -> List[str]:
        return [m.id for m in self.modules.values() if m.core]


registry = Registry()


def tool(name: str, title: str, description: str, input: Type[BaseModel], risk: Risk, roles: FrozenSet[str], *,
         verify: Optional[Callable] = None, flow: bool = True) -> Callable[[Callable], Tool]:
    """Decorator: turns a run function into a Tool."""

    def wrap(fn: Callable[[ToolContext, Any], ToolResult]) -> Tool:
        return Tool(name=name, title=title, description=description, input=input, risk=risk, roles=roles,
                    run=fn, verify=verify, flow=flow)

    return wrap
