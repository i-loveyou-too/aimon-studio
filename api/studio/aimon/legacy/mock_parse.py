"""Plain parsers for answer keys and question tables, tried before any AI call.

Accepts what teachers usually paste: JSON, CSV, TSV (copied from Excel or Google Sheets),
markdown tables, and answer keys like "1.③ 2.⑤ 3) 4 21번 17". Returns rows in the draft shape
used by the import editor. Nothing here guesses: a value that is not in the text stays empty.
"""

from __future__ import annotations

import csv
from datetime import date
import io
import json
import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

CIRCLED = {"①": "1", "②": "2", "③": "3", "④": "4", "⑤": "5"}
FORMS = ("choice", "short", "essay")
DIFFICULTIES = ("하", "중", "상", "최상")

# header text (lowercased, spaces removed) -> row key
HEADERS: Dict[str, str] = {}
for key, names in {
    "no": ["번호", "문항", "문항번호", "문제번호", "no", "no.", "num", "number", "q", "#", "문번"],
    "answer": ["정답", "답", "answer", "ans", "key", "정답번호"],
    "points": ["배점", "점수", "점", "points", "point", "pts", "score"],
    "form": ["형식", "문항형식", "문제형식", "출제형식", "form", "format", "객관식/주관식", "문항유형구분"],
    "qtype": ["유형", "문제유형", "문항유형", "qtype", "type"],
    "area": ["과목", "영역", "area", "subject", "선택과목"],
    "big_unit": ["대단원", "chapter", "bigunit", "big_unit", "단원(대)"],
    "unit": ["단원", "소단원", "중단원", "unit", "단원(소)"],
    "concept": ["개념", "핵심개념", "concept", "keyconcept"],
    "difficulty": ["난이도", "difficulty", "level", "예상난이도"],
    "source_note": ["출처", "source", "기출"],
    "public_rate": ["정답률", "rate", "correctrate"],
}.items():
    for n in names:
        HEADERS[n] = key


def header_key(cell: str) -> Optional[str]:
    k = re.sub(r"[\s_\-·]", "", cell.strip().lower()).strip("*:")
    return HEADERS.get(k) or HEADERS.get(cell.strip().lower())


def norm_answer(value) -> str:
    if value is None:
        return ""
    v = str(value).strip()
    for c, d in CIRCLED.items():
        v = v.replace(c, d)
    v = re.sub(r"\s+", "", v)
    v = re.sub(r"(번|점)$", "", v)
    return v


def norm_form(value, answer: str = "") -> Optional[str]:
    v = str(value or "").strip().lower()
    if v:
        if any(w in v for w in ("객관", "선택", "choice", "mc", "5지")):
            return "choice"
        if any(w in v for w in ("서술", "논술", "essay")):
            return "essay"
        if any(w in v for w in ("단답", "주관", "short")):
            return "short"
    return None


def infer_form(answer: str) -> str:
    if answer in {"1", "2", "3", "4", "5"}:
        return "choice"
    return "short"


def norm_points(value) -> Optional[int]:
    if value is None or value == "":
        return None
    m = re.search(r"\d+(?:\.\d+)?", str(value))
    if not m:
        return None
    p = round(float(m.group()))
    return p if 1 <= p <= 30 else None


def norm_int(value, lo: int, hi: int) -> Optional[int]:
    m = re.search(r"\d+", str(value or ""))
    if not m:
        return None
    n = int(m.group())
    return n if lo <= n <= hi else None


def norm_difficulty(value) -> Optional[str]:
    v = str(value or "").strip()
    if not v:
        return None
    if v in DIFFICULTIES:
        return v
    low = v.lower()
    if "최상" in v or "킬러" in v or low in ("very hard", "killer"):
        return "최상"
    if v.startswith("상") or low in ("hard", "high"):
        return "상"
    if v.startswith("중") or low in ("medium", "mid", "normal"):
        return "중"
    if v.startswith("하") or low in ("easy", "low"):
        return "하"
    return None


def clip(value, n: int) -> Optional[str]:
    v = " ".join(str(value or "").split())
    return v[:n] or None


def blank_row(no: int) -> dict:
    return {
        "no": no,
        "form": "choice",
        "answer": "",
        "answer_status": "unverified",
        "answer_from": None,
        "points": None,
        "area": None,
        "big_unit": None,
        "unit": None,
        "concept": None,
        "qtype": None,
        "difficulty": None,
        "source_note": None,
        "public_rate": None,
    }


def make_row(raw: dict, origin: str = "text") -> Optional[dict]:
    """``raw`` uses row keys. Answers typed or pasted by the teacher count as verified."""
    no = norm_int(raw.get("no"), 1, 200)
    if no is None:
        return None
    row = blank_row(no)
    ans = norm_answer(raw.get("answer"))
    form = norm_form(raw.get("form")) or (infer_form(ans) if ans else "choice")
    if form == "choice" and ans and ans not in {"1", "2", "3", "4", "5"}:
        form = "short"
    row["form"] = form
    if ans and form != "essay":
        row["answer"] = ans
        row["answer_status"] = "verified"
        row["answer_from"] = origin
    row["points"] = norm_points(raw.get("points"))
    for k, n in (("area", 30), ("big_unit", 60), ("unit", 60), ("concept", 120), ("qtype", 20), ("source_note", 120)):
        row[k] = clip(raw.get(k), n)
    row["difficulty"] = norm_difficulty(raw.get("difficulty"))
    row["public_rate"] = norm_int(raw.get("public_rate"), 0, 100)
    return row


@dataclass
class Parsed:
    kind: str  # json | table | answer_key
    rows: List[dict]
    meta: dict = field(default_factory=dict)
    coverage: float = 1.0  # share of the text that the parser understood

    @property
    def complete(self) -> bool:
        return bool(self.rows) and self.coverage >= 0.6


# ---------------------------------------------------------------- JSON


def _strip_fence(text: str) -> str:
    m = re.match(r"^\s*```(?:json|csv|tsv|markdown|md)?\s*\n(.*?)\n```\s*$", text, re.S)
    return m.group(1) if m else text


def parse_json(text: str) -> Optional[Parsed]:
    t = _strip_fence(text).strip()
    if not t or t[0] not in "[{":
        return None
    try:
        data = json.loads(t)
    except json.JSONDecodeError:
        return None
    meta = {}
    items = data
    if isinstance(data, dict):
        for k in ("title", "시험명", "name"):
            if isinstance(data.get(k), str):
                meta["title"] = clip(data[k], 120)
        for k in ("subject", "과목"):
            if isinstance(data.get(k), str):
                meta["subject"] = clip(data[k], 30)
        items = next((data[k] for k in ("questions", "문항", "items", "answers") if isinstance(data.get(k), (list, dict))), None)
        if isinstance(items, dict):  # {"1": "3", "2": "5"}
            items = [{"no": k, "answer": v} for k, v in items.items()]
    if not isinstance(items, list):
        return None
    rows = []
    for it in items:
        if not isinstance(it, dict):
            continue
        raw = {}
        for k, v in it.items():
            key = header_key(str(k))
            if key and key not in raw:
                raw[key] = v
        r = make_row(raw)
        if r:
            rows.append(r)
    return Parsed("json", rows, meta) if rows else None


# ---------------------------------------------------------------- tables (CSV, TSV, markdown)


def _split_rows(text: str) -> Optional[List[List[str]]]:
    lines = [ln for ln in text.splitlines() if ln.strip()]
    if len(lines) < 2:
        return None
    if sum(1 for ln in lines if ln.strip().startswith("|")) >= max(2, len(lines) // 2):
        rows = []
        for ln in lines:
            s = ln.strip()
            if not s.startswith("|"):
                continue
            cells = [c.strip() for c in s.strip("|").split("|")]
            if all(re.fullmatch(r":?-{2,}:?", c) or not c for c in cells):
                continue  # |---|---|
            rows.append(cells)
        return rows
    if sum(1 for ln in lines if "\t" in ln) >= max(2, len(lines) // 2):
        return [[c.strip() for c in ln.split("\t")] for ln in lines]
    if all(re.fullmatch(r"\s*\d{1,3}(\s+[①②③④⑤\d]{1,3}점?){1,2}\s*", ln) for ln in lines):
        return [ln.split() for ln in lines]  # "1 3 2" per line: 번호 정답 배점
    if sum(1 for ln in lines if "," in ln) >= max(2, len(lines) * 2 // 3):
        return [[c.strip() for c in r] for r in csv.reader(io.StringIO("\n".join(lines)))]
    return None


def parse_table(text: str) -> Optional[Parsed]:
    rows = _split_rows(_strip_fence(text))
    if not rows:
        return None
    head = [header_key(c) for c in rows[0]]
    if "no" in head or "answer" in head:
        cols = head
        body = rows[1:]
    elif all(re.fullmatch(r"\d{1,3}", r[0] or "") for r in rows if r):
        # No header: 번호, 정답, 배점 in that order (the usual copy from a score sheet).
        cols = ["no", "answer", "points"][: max(len(r) for r in rows)]
        body = rows
    else:
        return None
    out = []
    for r in body:
        raw = {}
        for i, key in enumerate(cols):
            if key and i < len(r) and key not in raw:
                raw[key] = r[i]
        if "no" not in raw:
            continue
        row = make_row(raw)
        if row:
            out.append(row)
    if not out:
        return None
    return Parsed("table", out, coverage=len(out) / max(1, len(body)))


# ---------------------------------------------------------------- answer keys


PAIR = re.compile(
    r"(?<![\d.])(\d{1,2})\s*(?:번|\.|\)|:|－|-|=)\s*([①②③④⑤]|\d{1,3})(?:\s*(?:번|\.))?(?:\s*[\(\[]\s*(\d{1,2})\s*점\s*[\)\]])?"
)
CIRCLED_PAIR = re.compile(r"(?<![\d.])(\d{1,2})\s*([①②③④⑤])")


def parse_answer_key(text: str) -> Optional[Parsed]:
    found: Dict[int, Tuple[str, Optional[int]]] = {}
    spans = []
    for rx in (PAIR, CIRCLED_PAIR):
        for m in rx.finditer(text):
            no = int(m.group(1))
            if no < 1 or no in found:
                continue
            pts = m.group(3) if rx is PAIR else None
            found[no] = (norm_answer(m.group(2)), int(pts) if pts else None)
            spans.append(m.span())
    if len(found) < 3:
        return None
    nos = sorted(found)
    covered = sum(b - a for a, b in spans)
    letters = len(re.sub(r"\s", "", text))
    mostly_key = covered / max(1, letters) >= 0.5
    # Inside prose, only trust pairs that run in order with few gaps, like a real answer key.
    if not mostly_key and nos[-1] - nos[0] + 1 > len(nos) * 2:
        return None
    rows = []
    for no in nos:
        ans, pts = found[no]
        r = make_row({"no": no, "answer": ans, "points": pts})
        if r:
            rows.append(r)
    coverage = min(1.0, covered / max(1, letters) * 1.15)
    return Parsed("answer_key", rows, coverage=coverage)


# ---------------------------------------------------------------- AIMON 양식 (template)

TEMPLATE_VERSION = "AIMON 모의고사 양식 v1"
TEMPLATE_COLUMNS = ["번호", "정답", "배점", "형식", "과목", "대단원", "단원", "개념", "유형", "난이도", "정답률"]
TEMPLATE = (
    f"# {TEMPLATE_VERSION}\n"
    "시험명: 2025학년도 6월 모의평가\n"
    "종류: 공식 모의고사\n"
    "시행일: 2025-06-04\n"
    "선택과목: 미적분\n"
    "문항 수: 30\n"
    "총점: 100\n"
    "등급컷: 1등급 84, 2등급 76, 3등급 68, 4등급 58, 5등급 47, 6등급 36, 7등급 26, 8등급 18\n"
    "정답 확인: 아니요\n"
    "메모:\n"
    "\n"
    "| " + " | ".join(TEMPLATE_COLUMNS) + " |\n"
    "|" + "---|" * len(TEMPLATE_COLUMNS) + "\n"
    "| 1 | 3 | 2 | 객관식 | 수학Ⅰ | 지수함수와 로그함수 | 지수 | 지수법칙 | 계산 | 하 |  |\n"
    "| 2 | 5 | 2 | 객관식 | 수학Ⅱ | 미분 | 미분계수 | 미분계수의 정의 | 계산 | 하 |  |\n"
    "| 16 | 12 | 3 | 주관식 | 수학Ⅰ | 수열 | 등차수열 | 일반항 | 계산 | 중 |  |\n"
)
TEMPLATE_PROMPT = (
    "첨부한 수학 시험지(와 정답표·해설지)를 보고 아래 양식을 그대로 채워 줘.\n"
    "규칙:\n"
    "1. 양식 말고 다른 말은 쓰지 말고, 코드블록 하나 안에 출력해.\n"
    "2. 시험지와 정답표에 실제로 있는 정보만 써. 모르거나 안 보이는 칸은 비워 둬 (추측 금지).\n"
    "3. 문항은 1번부터 마지막 번호까지 한 줄씩 빠짐없이 써.\n"
    "4. 정답: 객관식은 1~5 숫자 하나, 주관식은 숫자만. 배점은 숫자만.\n"
    "5. 형식은 객관식/주관식/서술형, 난이도는 하/중/상/최상 중 하나.\n"
    "6. 등급컷은 시험지에 있는 등급만 써 (예: 1등급 84, 2등급 76). 없으면 '등급컷:' 줄을 비워 둬.\n"
    "7. '정답 확인: 아니요'는 그대로 둬 (선생님이 확인 후 바꿔요).\n"
    "8. 예시 행 3개는 지우고 실제 문항으로 채워.\n"
    "\n" + TEMPLATE
)

META_LINE = re.compile(r"^\s*[-*•]?\s*([가-힣A-Za-z][가-힣A-Za-z ]{0,9}?)\s*[:：]\s*(.*?)\s*$")
META_KEYS = {
    "시험명": "title", "시험이름": "title", "시험": "title", "title": "title",
    "과목": "subject", "subject": "subject",
    "종류": "kind", "시험종류": "kind",
    "시행일": "held_on", "응시일": "held_on", "시험일": "held_on", "날짜": "held_on", "date": "held_on",
    "선택과목": "elective", "선택": "elective",
    "문항수": "question_count", "문제수": "question_count",
    "총점": "total_points", "만점": "total_points",
    "등급컷": "grade_cuts", "컷": "grade_cuts",
    "정답확인": "answers_checked",
    "메모": "memo",
}
EMPTY = {"", "-", "–", "없음", "(없음)", "모름", "미상", "n/a", "na", "null", "none"}


def _meta_value(key: str, v: str):
    v = v.strip().strip("`").strip()
    if v.lower() in EMPTY:
        return None
    if key in ("title", "subject", "elective", "memo"):
        return clip(v, {"title": 120, "memo": 300}.get(key, 30))
    if key == "kind":
        if any(w in v for w in ("공식", "평가원", "교육청", "수능", "학력평가", "모의평가")):
            return "official"
        if any(w in v for w in ("학원", "수업", "자체")):
            return "class"
        if "사설" in v or "개인" in v:
            return "private"
        return None
    if key == "held_on":
        m = re.search(r"(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})", v)
        if not m:
            return None
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
        except ValueError:
            return None
    if key == "question_count":
        return norm_int(v, 1, 200)
    if key == "total_points":
        return norm_int(v, 1, 1000)
    if key == "grade_cuts":
        by_grade = re.findall(r"(\d)\s*등급\s*[:：=]?\s*(\d{1,3})", v)
        cuts = [int(c) for _g, c in sorted(by_grade, key=lambda x: int(x[0]))] if by_grade else [int(n) for n in re.findall(r"\d{1,3}", v)]
        cuts = [c for c in cuts if 0 < c <= 1000][:8]
        # cut scores go down from 1등급; anything else is not a cut list
        if by_grade:  # "1등급 88 / 3등급 71": keep each at its own 등급, blanks between
            pos = [None] * 8
            for g, cut in by_grade:
                if 1 <= int(g) <= 8 and 0 < int(cut) <= 1000:
                    pos[int(g) - 1] = int(cut)
            while pos and pos[-1] is None:
                pos.pop()
            cuts = pos
        known = [c for c in cuts if c is not None]
        if not known or any(a <= b for a, b in zip(known, known[1:])):
            return None
        return cuts
    if key == "answers_checked":
        return v.startswith(("예", "네", "y", "Y", "확인함", "o", "O"))
    return None


def parse_template(text: str) -> Optional[Parsed]:
    """``key: value`` lines (시험명, 시행일, 문항 수, 총점, 등급컷 …) plus one 문항 table.

    This is the format a teacher can ask ChatGPT etc. to fill in and paste here; it is read
    entirely without Gemini. Answers count as verified only with "정답 확인: 예".
    """
    t = text
    m = re.search(r"```[a-zA-Z]*[ \t]*\n(.*?)```", t, re.S)
    if m:
        t = m.group(1)
    meta: dict = {}
    table: List[str] = []
    for line in t.splitlines():
        s = line.strip()
        if s.startswith("|"):
            table.append(s)
            continue
        if not s or s.startswith("#"):
            continue
        mm = META_LINE.match(s)
        if mm:
            key = META_KEYS.get(re.sub(r"\s+", "", mm.group(1)).lower())
            if key:
                val = _meta_value(key, mm.group(2))
                if val is not None and key not in meta:
                    meta[key] = val
    if not meta or len(table) < 2:
        return None
    parsed = parse_table("\n".join(table))
    if not parsed:
        return None
    checked = meta.pop("answers_checked", False)
    if not checked:
        for r in parsed.rows:
            if r["answer"]:
                r["answer_status"] = "unverified"
                r["answer_from"] = "template"
    else:
        for r in parsed.rows:
            if r["answer"]:
                r["answer_from"] = "template"
    return Parsed("template", parsed.rows, meta, coverage=parsed.coverage)


def parse_structured(text: Optional[str]) -> Optional[Parsed]:
    if not text or not text.strip():
        return None
    for fn in (parse_template, parse_json, parse_table, parse_answer_key):
        p = fn(text)
        if p:
            return p
    return None


# ---------------------------------------------------------------- checks shared with the editor


def check_rows(rows: List[dict], expected_count: Optional[int] = None, expected_total: Optional[int] = None) -> List[dict]:
    """Problems the teacher should look at before registering: {code, message, nos}."""
    issues = []
    nos = [r.get("no") for r in rows if isinstance(r.get("no"), int)]
    dup = sorted({n for n in nos if nos.count(n) > 1})
    if dup:
        issues.append({"code": "duplicate", "message": "번호가 겹치는 문항이 있어요.", "nos": dup})
    if nos:
        top = max(max(nos), expected_count or 0)
        missing = [n for n in range(1, top + 1) if n not in set(nos)]
        if missing:
            issues.append({"code": "missing", "message": "빠진 번호가 있어요.", "nos": missing})
    need = sorted(r["no"] for r in rows if r.get("form") != "essay" and (not r.get("answer") or r.get("answer_status") != "verified"))
    if need:
        issues.append({"code": "answer", "message": "정답 확인이 필요한 문항이에요. 확인 전에는 자동 채점하지 않아요.", "nos": need})
    bad = sorted(r["no"] for r in rows if r.get("form") == "choice" and r.get("answer") and r["answer"] not in {"1", "2", "3", "4", "5"})
    if bad:
        issues.append({"code": "choice", "message": "객관식인데 정답이 1–5가 아니에요.", "nos": bad})
    pts = [r.get("points") for r in rows]
    known = [p for p in pts if isinstance(p, int)]
    if known and len(known) < len(rows):
        issues.append({"code": "points_partial", "message": "배점이 빠진 문항이 있어요.", "nos": sorted(r["no"] for r in rows if not isinstance(r.get("points"), int))})
    if expected_total and known and len(known) == len(rows) and sum(known) != expected_total:
        issues.append({"code": "points_total", "message": f"배점 합이 {sum(known)}점이라 {expected_total}점과 달라요.", "nos": []})
    return issues
