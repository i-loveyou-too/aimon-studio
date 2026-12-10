"""Reading a Korean request without AI: student names, dates/times, colors, numbers.

Student-name matching is carried over from AIMON 2.1 `assist_parse.find_students`
(full names first, then given names of 3-character names, with Korean particles).
"""

from __future__ import annotations

import re
from datetime import date, datetime, time, timedelta
from typing import List, Optional, Tuple
from zoneinfo import ZoneInfo

KST = ZoneInfo("Asia/Seoul")

PARTICLE = r"(?:이)?(?:한테|에게|랑|하고|의|네|꺼|거|가|는|은|도|를|을)?(?:도|는|가)?"


def find_students(text: str, roster: List[dict]) -> List[Tuple[dict, int]]:
    """roster: [{id, name}]. Returns [(student, position)] in text order; ambiguous given names keep both."""
    found: List[Tuple[dict, int]] = []
    taken: List[Tuple[int, int]] = []
    names = []
    for s in roster:
        n = (s.get("name") or "").strip()
        if not n:
            continue
        names.append((n, s))
        if len(n) == 3:
            names.append((n[1:], s))
    names.sort(key=lambda x: -len(x[0]))
    for n, s in names:
        for m in re.finditer(re.escape(n) + PARTICLE + r"(?![가-힣])", text):
            span = (m.start(), m.end())
            if any(a < span[1] and span[0] < b for a, b in taken if (a, b) != span):
                continue
            taken.append(span)
            if not any(x[0]["id"] == s["id"] for x in found):
                found.append((s, m.start()))
    found.sort(key=lambda x: x[1])
    return found


def given_name_ambiguous(text: str, roster: List[dict]) -> List[List[dict]]:
    """Groups of students that share a given name used in the text without a surname."""
    groups = {}
    for s in roster:
        n = s["name"]
        if len(n) == 3:
            groups.setdefault(n[1:], []).append(s)
    out = []
    for g, ss in groups.items():
        if len(ss) > 1 and re.search(re.escape(g) + PARTICLE + r"(?![가-힣])", text) and not any(s["name"] in text for s in ss):
            out.append(ss)
    return out


# ---------------------------------------------------------------- dates & times

WEEKDAY = {"월": 0, "화": 1, "수": 2, "목": 3, "금": 4, "토": 5, "일": 6}
REL_DAY = {"오늘": 0, "내일": 1, "모레": 2, "글피": 3}


def today_kst(now: Optional[datetime] = None) -> date:
    return (now or datetime.now(KST)).astimezone(KST).date()


def parse_date(text: str, now: Optional[datetime] = None) -> Optional[date]:
    t0 = today_kst(now)
    for w, n in REL_DAY.items():
        if w in text:
            return t0 + timedelta(days=n)
    m = re.search(r"(\d{4})[.\-/년]\s*(\d{1,2})[.\-/월]\s*(\d{1,2})", text)
    if m:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.search(r"(\d{1,2})\s*월\s*(\d{1,2})\s*일", text) or re.search(r"(?<![\d:])(\d{1,2})/(\d{1,2})(?![\d/])", text)
    if m:
        mo, d = int(m.group(1)), int(m.group(2))
        y = t0.year
        try:
            cand = date(y, mo, d)
        except ValueError:
            return None
        if cand < t0 - timedelta(days=60):
            cand = date(y + 1, mo, d)
        return cand
    m = re.search(r"(다음\s*주|담주|이번\s*주)?\s*([월화수목금토일])요일", text)
    if m:
        wd = WEEKDAY[m.group(2)]
        if m.group(1) and m.group(1).replace(" ", "") in ("다음주", "담주"):
            monday = t0 - timedelta(days=t0.weekday()) + timedelta(days=7)
            return monday + timedelta(days=wd)
        delta = (wd - t0.weekday()) % 7
        return t0 + timedelta(days=delta)
    return None


def parse_time(text: str) -> Optional[time]:
    m = re.search(r"(오전|오후|저녁|밤|낮|새벽|아침)?\s*(\d{1,2})\s*시\s*(반|(\d{1,2})\s*분)?", text)
    if not m:
        m2 = re.search(r"(?<!\d)(\d{1,2}):(\d{2})(?!\d)", text)
        if m2:
            return time(int(m2.group(1)) % 24, int(m2.group(2)))
        return None
    ap, h = m.group(1), int(m.group(2))
    mi = 30 if m.group(3) == "반" else int(m.group(4) or 0)
    if ap in ("오후", "저녁", "밤") and h < 12:
        h += 12
    elif ap in ("오전", "새벽", "아침") and h == 12:
        h = 0
    elif ap is None and 1 <= h <= 8:
        h += 12  # 학원 수업 시간대: "7시" = 19시
    if h > 23 or mi > 59:
        return None
    return time(h, mi)


def parse_datetime(text: str, now: Optional[datetime] = None) -> Optional[datetime]:
    d = parse_date(text, now)
    t = parse_time(text)
    if d is None and t is None:
        return None
    return datetime.combine(d or today_kst(now), t or time(0, 0), KST)


def parse_duration_minutes(text: str) -> Optional[int]:
    m = re.search(r"(\d+)\s*시간(?:\s*(\d+)\s*분)?", text)
    if m:
        return int(m.group(1)) * 60 + int(m.group(2) or 0)
    m = re.search(r"(\d+)\s*분\s*(?:동안|짜리)", text)
    return int(m.group(1)) if m else None


# ---------------------------------------------------------------- misc

COLORS = {
    "빨강": "#d33b2c", "빨간": "#d33b2c", "레드": "#d33b2c",
    "파랑": "#1f5fbf", "파란": "#1f5fbf", "블루": "#1f5fbf", "남색": "#1b2f6b",
    "초록": "#2e7d32", "녹색": "#2e7d32", "그린": "#2e7d32",
    "검정": "#111111", "검은": "#111111", "블랙": "#111111",
    "보라": "#6a3fa0", "주황": "#e2711d", "오렌지": "#e2711d", "분홍": "#d63384", "핑크": "#d63384",
}


def find_color(text: str) -> Optional[str]:
    m = re.search(r"#[0-9a-fA-F]{6}", text)
    if m:
        return m.group(0).lower()
    for k, v in COLORS.items():
        if k in text:
            return v
    return None


def split_items(text: str) -> List[str]:
    """'올림포스 82~86, 오답노트 / 모의고사' -> items."""
    parts = re.split(r"\s*(?:,|/|·|\n|그리고)\s*", text)
    return [p.strip(" .") for p in parts if p.strip(" .")]
