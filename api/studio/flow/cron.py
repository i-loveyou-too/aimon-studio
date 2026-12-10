"""5-field cron (minute hour day-of-month month day-of-week), evaluated in KST. 0 or 7 = Sunday."""

from __future__ import annotations

from datetime import datetime
from typing import Set


class CronError(ValueError):
    pass


def _field(spec: str, lo: int, hi: int) -> Set[int]:
    out: Set[int] = set()
    for part in spec.split(","):
        step = 1
        if "/" in part:
            part, s = part.split("/", 1)
            step = int(s)
            if step < 1:
                raise CronError("step")
        if part == "*":
            a, b = lo, hi
        elif "-" in part:
            a, b = (int(x) for x in part.split("-", 1))
        else:
            a = b = int(part)
        if a < lo or b > hi or a > b:
            raise CronError(f"범위 밖: {part}")
        out.update(range(a, b + 1, step))
    return out


def parse(expr: str):
    parts = expr.split()
    if len(parts) != 5:
        raise CronError("cron은 5칸이어야 해요 (분 시 일 월 요일)")
    try:
        mi, h, dom, mon, dow = (_field(parts[0], 0, 59), _field(parts[1], 0, 23), _field(parts[2], 1, 31),
                                _field(parts[3], 1, 12), _field(parts[4], 0, 7))
    except ValueError as e:
        raise CronError(str(e))
    if 7 in dow:
        dow = (dow - {7}) | {0}
    return mi, h, dom, mon, dow, parts[2] == "*", parts[4] == "*"


def matches(expr: str, t: datetime) -> bool:
    """t must already be in KST."""
    mi, h, dom, mon, dow, dom_any, dow_any = parse(expr)
    if t.minute not in mi or t.hour not in h or t.month not in mon:
        return False
    cron_dow = (t.weekday() + 1) % 7  # python Monday=0 → cron Sunday=0
    d_ok, w_ok = t.day in dom, cron_dow in dow
    if dom_any or dow_any:
        return d_ok and w_ok
    return d_ok or w_ok  # classic cron: either restricted field may match


def describe(expr: str) -> str:
    parts = expr.split()
    if len(parts) != 5:
        return expr
    mi, h, dom, mon, dow = parts
    days = "일월화수목금토일"
    when = ""
    if dow != "*" and dom == "*":
        when = "매주 " + ",".join(days[int(x)] for x in dow.split(",") if x.isdigit()) + "요일"
    elif dom != "*":
        when = f"매달 {dom}일"
    else:
        when = "매일"
    if h.isdigit() and mi.isdigit():
        return f"{when} {int(h):02d}:{int(mi):02d}"
    return f"{when} ({expr})"
