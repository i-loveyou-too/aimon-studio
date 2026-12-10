"""Tiny, safe expressions for flows. No eval.

Templates:  "{{event.subject_id}}" (whole string → raw value, may be a list), "리포트 {{today}}" (text).
Conditions: "len(event.wrong) >= 3", "event.score < 60 and event.subject_id != null".
Names:      event.*, item.* (for_each), today, yesterday, week_start, last_week_start, last_week_end,
            month_start, days_ago_7 … (days_ago_N), days_later_N.
"""

from __future__ import annotations

import re
from datetime import date, timedelta
from typing import Any, Dict, List

TPL = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")


class ExprError(ValueError):
    pass


def scope_for(today: date, event: Dict[str, Any] | None = None, item: Dict[str, Any] | None = None) -> Dict[str, Any]:
    mon = today - timedelta(days=today.weekday())
    return {"event": event or {}, "item": item or {}, "today": today.isoformat(),
            "yesterday": (today - timedelta(days=1)).isoformat(), "week_start": mon.isoformat(),
            "last_week_start": (mon - timedelta(days=7)).isoformat(), "last_week_end": (mon - timedelta(days=1)).isoformat(),
            "month_start": today.replace(day=1).isoformat(), "_today": today}


def lookup(path: str, scope: Dict[str, Any]) -> Any:
    path = path.strip()
    m = re.fullmatch(r"days_(ago|later)_(\d{1,3})", path)
    if m:
        n = int(m.group(2))
        return (scope["_today"] + timedelta(days=n if m.group(1) == "later" else -n)).isoformat()
    cur: Any = scope
    for part in path.split("."):
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*|\d+", part) or part.startswith("_"):
            raise ExprError(f"이해할 수 없는 이름: {path}")
        if isinstance(cur, list) and part.isdigit():
            cur = cur[int(part)] if int(part) < len(cur) else None
        elif isinstance(cur, dict):
            if part not in cur and cur is scope:
                raise ExprError(f"없는 이름: {path}")
            cur = cur.get(part)
        else:
            return None
    return cur


def render(value: Any, scope: Dict[str, Any]) -> Any:
    """Fill templates in a step input (recursively)."""
    if isinstance(value, str):
        m = TPL.fullmatch(value.strip())
        if m:
            return lookup(m.group(1), scope)
        return TPL.sub(lambda mm: "" if (v := lookup(mm.group(1), scope)) is None else str(v), value)
    if isinstance(value, list):
        return [render(v, scope) for v in value]
    if isinstance(value, dict):
        return {k: render(v, scope) for k, v in value.items()}
    return value


TOK = re.compile(r"\s*(?:(\d+(?:\.\d+)?)|('[^']*'|\"[^\"]*\")|(==|!=|>=|<=|>|<|\(|\))|(len|and|or|not|true|false|null)\b|([A-Za-z_][\w.]*))")


def _tokens(s: str) -> List[tuple]:
    out, pos = [], 0
    s = s.strip()
    while pos < len(s):
        m = TOK.match(s, pos)
        if not m or m.end() == pos:
            raise ExprError(f"조건을 읽을 수 없어요: {s[pos:pos + 20]}")
        num, st, op, kw, name = m.groups()
        if num is not None:
            out.append(("v", float(num) if "." in num else int(num)))
        elif st is not None:
            out.append(("v", st[1:-1]))
        elif op is not None:
            out.append(("op", op))
        elif kw is not None:
            out.append(("v", {"true": True, "false": False, "null": None}[kw]) if kw in ("true", "false", "null") else ("kw", kw))
        else:
            out.append(("name", name))
        pos = m.end()
    return out


def check(cond: str | None, scope: Dict[str, Any]) -> bool:
    """Evaluate a condition. Grammar: or_expr := and_expr ('or' and_expr)*; and_expr := not_expr ('and' not_expr)*;
    not_expr := 'not' not_expr | cmp; cmp := term (op term)?; term := value | name | len(name) | '(' or_expr ')'."""
    if not cond or not cond.strip():
        return True
    toks = _tokens(cond)
    i = 0

    def peek():
        return toks[i] if i < len(toks) else (None, None)

    def take():
        nonlocal i
        if i >= len(toks):
            raise ExprError("조건이 중간에 끝났어요")
        i += 1
        return toks[i - 1]

    def term():
        k, v = take()
        if k == "v":
            return v
        if k == "name":
            return lookup(v, scope)
        if k == "kw" and v == "len":
            if take() != ("op", "("):
                raise ExprError("len( 다음에 이름이 필요해요")
            x = or_expr()
            if take() != ("op", ")"):
                raise ExprError("괄호가 닫히지 않았어요")
            return len(x) if isinstance(x, (list, str, dict)) else 0
        if (k, v) == ("op", "("):
            x = or_expr()
            if take() != ("op", ")"):
                raise ExprError("괄호가 닫히지 않았어요")
            return x
        raise ExprError(f"조건 문법 오류: {v}")

    def cmp():
        a = term()
        k, v = peek()
        if k == "op" and v in ("==", "!=", ">=", "<=", ">", "<"):
            take()
            b = term()
            if v == "==":
                return a == b
            if v == "!=":
                return a != b
            try:
                return {">=": a >= b, "<=": a <= b, ">": a > b, "<": a < b}[v]
            except TypeError:
                return False
        return a

    def not_expr():
        if peek() == ("kw", "not"):
            take()
            return not not_expr()
        return cmp()

    def and_expr():
        x = not_expr()
        while peek() == ("kw", "and"):
            take()
            y = not_expr()
            x = bool(x) and bool(y)
        return x

    def or_expr():
        x = and_expr()
        while peek() == ("kw", "or"):
            take()
            y = and_expr()
            x = bool(x) or bool(y)
        return x

    r = or_expr()
    if i != len(toks):
        raise ExprError("조건 끝에 알 수 없는 내용이 있어요")
    return bool(r)
