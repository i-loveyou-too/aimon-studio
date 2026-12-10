"""Spec validation: schema (pydantic) + registry rules (blocks, props, tools, events, module use)."""

from __future__ import annotations

from typing import Any, Dict, List, Set

from pydantic import ValidationError

from .schema import Spec


class SpecInvalid(ValueError):
    def __init__(self, problems: List[str]):
        super().__init__("; ".join(problems))
        self.problems = problems


def _fmt(e: ValidationError) -> List[str]:
    return [f"{'/'.join(str(x) for x in err['loc'])}: {err['msg']}" for err in e.errors(include_url=False)]


def validate_spec(raw: Dict[str, Any], installed: Set[str]) -> Dict[str, Any]:
    """Returns the normalized spec (defaults filled in) or raises SpecInvalid with every problem found."""
    from ..modules.registry import registry

    try:
        spec = Spec.model_validate(raw)
    except ValidationError as e:
        raise SpecInvalid(_fmt(e))

    problems: List[str] = []
    for mid, use in spec.modules.items():
        m = registry.modules.get(mid)
        if m is None:
            problems.append(f"modules/{mid}: 없는 모듈")
            continue
        if mid not in installed:
            problems.append(f"modules/{mid}: 워크스페이스에서 켜지 않은 모듈")
        try:
            use.settings = m.settings.model_validate(use.settings).model_dump(mode="json")
        except ValidationError as e:
            problems += [f"modules/{mid}/settings/{p}" for p in _fmt(e)]

    used = set(spec.modules) | set(registry.core_ids())
    for p in spec.pages:
        for s in p.sections:
            for b in s.blocks:
                where = f"pages/{p.id}/{s.id}/{b.id}"
                bd = registry.blocks.get(b.type)
                if bd is None:
                    problems.append(f"{where}: 없는 블록 {b.type}")
                    continue
                if bd.module not in used:
                    problems.append(f"{where}: {bd.module} 모듈이 modules에 없음")
                if p.audience not in bd.audiences:
                    problems.append(f"{where}: {b.type}은(는) {p.audience} 화면에 둘 수 없음")
                try:
                    b.props = bd.props.model_validate(b.props).model_dump(mode="json")
                except ValidationError as e:
                    problems += [f"{where}/props/{x}" for x in _fmt(e)]

    events = set(registry.events())
    for f in spec.flows:
        if f.trigger.kind == "event" and f.trigger.event not in events:
            problems.append(f"flows/{f.id}: 없는 이벤트 {f.trigger.event}")
        elif f.trigger.kind == "event" and f.trigger.event.split(".")[0] not in used:
            problems.append(f"flows/{f.id}: {f.trigger.event.split('.')[0]} 모듈이 modules에 없음")
        if f.trigger.kind == "schedule":
            from ..flow.cron import CronError, parse as parse_cron

            try:
                parse_cron(f.trigger.cron or "")
            except CronError as e:
                problems.append(f"flows/{f.id}: 예약 시간(cron)이 올바르지 않음 — {e}")
        for st in f.steps:
            if st.when:
                from ..flow.expr import ExprError, _tokens

                try:
                    _tokens(st.when)
                except ExprError as e:
                    problems.append(f"flows/{f.id}/{st.id}: 조건 — {e}")
            t = registry.tools.get(st.tool)
            if t is None:
                problems.append(f"flows/{f.id}/{st.id}: 없는 도구 {st.tool}")
            elif not t.flow:
                problems.append(f"flows/{f.id}/{st.id}: {st.tool}은(는) 자동화에서 쓸 수 없음")
            elif t.module not in used:
                problems.append(f"flows/{f.id}/{st.id}: {t.module} 모듈이 modules에 없음")

    if problems:
        raise SpecInvalid(problems)
    return spec.model_dump(mode="json")
