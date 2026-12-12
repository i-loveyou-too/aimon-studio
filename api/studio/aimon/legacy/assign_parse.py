"""Plain parsing for homework lists, tried before any AI call, and the shared clean-up/matching.

Handles what a teacher pastes: markdown checklists ("- [ ] 쎈 p.40-48"), bullets, numbered
lists, and 카카오톡 공지 copied with "[림쌤] [오후 3:21]" prefixes. One line, one homework.
Nothing is guessed: a page range, a due date or a priority is only filled when the text says it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from difflib import SequenceMatcher
from typing import Dict, List, Optional, Tuple

KST = timezone(timedelta(hours=9))
KINDS = ("basic", "FIX", "PATCH", "mock")
WEEKDAYS = "월화수목금토일"

BULLET = re.compile(r"^\s*(?:[-*•·▪◦‣]|\d{1,2}[.)]|[①-⑳]|\[\s?[xX✓✔ ]?\s?\]|☐|☑|□|■|✅|✔️?)\s*(?:\[\s?[xX ]?\s?\]\s*)?")
KAKAO_PREFIX = re.compile(r"^\s*\[[^\]]{1,20}\]\s*\[(?:오전|오후)\s*\d{1,2}:\d{2}\]\s*")
KAKAO_DATE_LINE = re.compile(r"^-+\s*\d{4}년\s*\d{1,2}월\s*\d{1,2}일.*-+$")
PAGES = re.compile(r"(?:p\.?|pp\.?|페이지|쪽)?\s*(\d{1,4})\s*(?:p|쪽|페이지)?\s*[-~–∼]\s*(\d{1,4})\s*(?:p|쪽|페이지)", re.I)
PAGES_P = re.compile(r"(?:p\.?|pp\.?)\s*(\d{1,4})(?:\s*[-~–∼]\s*(\d{1,4}))?", re.I)
PAGE_ONE = re.compile(r"(\d{1,4})\s*(?:쪽|페이지)")
PROBLEMS = re.compile(r"((?:\d{1,4}\s*[-~–∼]\s*\d{1,4}|\d{1,4})(?:\s*,\s*(?:\d{1,4}\s*[-~–∼]\s*\d{1,4}|\d{1,4}))*)\s*번")
FIXPATCH = re.compile(r"\b(FIX|PATCH|픽스|패치)\s*#?\s*(\d{1,3})?", re.I)
MOCK = re.compile(r"(모의고사|모평|학평|실모|실전\s*모의|수능\s*기출\s*회차)")
# "3회 모의고사 오답 하기": homework about a 모의고사 already taken, not a 모의고사 to sit
MOCK_REVIEW = re.compile(r"오답|복습|다시\s*풀|해설|정리|틀린|분석")
HIGH = re.compile(r"(★|⭐|‼|!!|중요|필수|급함|급해|우선)")
LOW = re.compile(r"(선택|여유\s*있으면|가능하면|optional)", re.I)
DUE_HINT = re.compile(r"(까지|마감|due)", re.I)
DUE_DATE_CORE = (
    r"(?:다음\s*주|담주|이번\s*주)?\s*[월화수목금토일]요일|"
    r"\d{1,2}\s*[/.월]\s*\d{1,2}\s*일?|\d{1,2}\s*일|오늘|내일|모레"
)
DUE_TIME = r"(?:(?:오전|오후|밤|저녁|아침)\s*)?\d{1,2}\s*시(?:\s*\d{1,2}\s*분|\s*반)?"
DUE_DATE_EXPR = r"(?:" + DUE_DATE_CORE + r")(?:\s*" + DUE_TIME + r")?"
DUE_PHRASE = re.compile(r"(?:" + DUE_DATE_EXPR + r"\s*(?:까지|마감)|마감\s*[:은]?\s*" + DUE_DATE_EXPR + r")")
MOCK_ROUND_RANGE = re.compile(r"(?<!\d)(\d{1,2})\s*(?:회\s*)?[~–∼-]\s*(\d{1,2})\s*회")
MOCK_ROUND_TOKEN = re.compile(r"(?<!\d)(\d{1,2})\s*회(?!\s*차)")


def tidy_title(s: str) -> str:
    t = re.sub(r"\([^)]*\)", " ", s)
    t = DUE_PHRASE.sub(" ", t)
    t = re.sub(r"(★|⭐|‼|!!|\[?중요\]?|\[?필수\]?)", " ", t)
    return re.sub(r"\s{2,}", " ", t).strip(" ,.-–~")


def clean_line(line: str) -> str:
    line = KAKAO_PREFIX.sub("", line)
    line = BULLET.sub("", line, count=1)
    return line.strip(" \t-–:")


def is_listish(lines: List[str]) -> bool:
    """A checklist, bullets or numbered lines: one homework per line, no AI needed."""
    body = [l for l in lines if l.strip() and not KAKAO_DATE_LINE.match(l.strip())]
    if not body:
        return False
    marked = sum(1 for l in body if BULLET.match(KAKAO_PREFIX.sub("", l)) and BULLET.match(KAKAO_PREFIX.sub("", l)).end() > 0)
    short = sum(1 for l in body if len(l.strip()) <= 60)
    return marked >= max(1, len(body) * 0.6) or (len(body) >= 2 and short == len(body) and marked >= 1)


# ---------------------------------------------------------------- dates


def resolve_due(text: str, today: date) -> Tuple[Optional[datetime], Optional[str]]:
    """Return (due datetime in KST, the words it came from). Default time 22:00 when only a day is given."""
    if not text:
        return None, None
    t = text
    hour, minute = 22, 0
    m = re.search(r"(오전|오후|밤|저녁|아침)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분|\s*반)?", t)
    if m and DUE_HINT.search(t[m.start():m.end() + 6] + t):
        h = int(m.group(2))
        if m.group(1) in ("오후", "밤", "저녁") and h < 12:
            h += 12
        if 0 <= h <= 23:
            hour = h
            minute = int(m.group(3)) if m.group(3) else (30 if "반" in m.group(0) else 0)
    d: Optional[date] = None
    word = None
    mm = re.search(r"(\d{1,2})\s*[/.월]\s*(\d{1,2})\s*일?", t)
    if mm:
        mo, da = int(mm.group(1)), int(mm.group(2))
        try:
            d = date(today.year, mo, da)
            if d < today - timedelta(days=60):
                d = date(today.year + 1, mo, da)
            word = mm.group(0)
        except ValueError:
            d = None
    if d is None:
        if re.search(r"오늘", t):
            d, word = today, "오늘"
        elif re.search(r"내일", t):
            d, word = today + timedelta(days=1), "내일"
        elif re.search(r"모레", t):
            d, word = today + timedelta(days=2), "모레"
        else:
            w = re.search(r"(다음\s*주|담주|이번\s*주)?\s*([월화수목금토일])요일", t)
            if w:
                target = WEEKDAYS.index(w.group(2))
                nxt = bool(w.group(1)) and w.group(1).replace(" ", "") in ("다음주", "담주")
                delta = (7 - today.weekday()) + target if nxt else (target - today.weekday()) % 7
                d, word = today + timedelta(days=delta), w.group(0).strip()
            else:
                ds = re.search(r"(\d{1,2})\s*일\s*(?:까지|마감)", t)
                if ds:
                    da = int(ds.group(1))
                    try:
                        d = date(today.year, today.month, da)
                        if d < today:
                            mo = today.month + 1
                            d = date(today.year + (mo > 12), (mo - 1) % 12 + 1, da)
                        word = ds.group(0)
                    except ValueError:
                        d = None
    if d is None:
        return None, None
    return datetime.combine(d, time(hour, minute), tzinfo=KST), word


# ---------------------------------------------------------------- one line


@dataclass
class Draft:
    title: str
    kind: str = "basic"
    textbook_name: Optional[str] = None
    page_from: Optional[int] = None
    page_to: Optional[int] = None
    problems: Optional[str] = None
    instructions: Optional[str] = None
    priority: Optional[str] = None  # high | low
    due_text: Optional[str] = None
    fix_no: Optional[int] = None
    mock_name: Optional[str] = None
    raw: str = ""
    extra: Dict = field(default_factory=dict)


def parse_line(line: str) -> Optional[Draft]:
    raw = line
    s = clean_line(line)
    if not s or len(s) < 2:
        return None
    d = Draft(title=tidy_title(s) or s, raw=raw.strip())
    fp = FIXPATCH.search(s)
    if fp:
        word = fp.group(1).upper()
        d.kind = "FIX" if word in ("FIX", "픽스") else "PATCH"
        d.fix_no = int(fp.group(2)) if fp.group(2) else None
    elif MOCK.search(s):
        d.mock_name = tidy_title(s) or s
        d.kind = "basic" if MOCK_REVIEW.search(s) else "mock"
    pm = PAGES.search(s) or PAGES_P.search(s)
    if pm:
        a = int(pm.group(1))
        b = int(pm.group(2)) if pm.lastindex and pm.group(2) else a
        d.page_from, d.page_to = min(a, b), max(a, b)
    else:
        one = PAGE_ONE.search(s)
        if one:
            d.page_from = d.page_to = int(one.group(1))
    pr = PROBLEMS.search(s)
    if pr:
        d.problems = re.sub(r"\s+", "", pr.group(1)).replace("~", "–").replace("-", "–") + "번"
    if HIGH.search(s):
        d.priority = "high"
    elif LOW.search(s):
        d.priority = "low"
    # '10회까지' / '30번까지' describe the assignment scope, not a due date.
    if DUE_PHRASE.search(s):
        d.due_text = s
    # 세부 지시: text in parentheses or after " - " / ":" that is not a range
    inst = [x.strip() for x in re.findall(r"\(([^)]{2,60})\)", s)]
    d.extra["attach_ref"] = bool(ATTACH_REF.search(s))
    inst = [x for x in inst if not ATTACH_REF.fullmatch(x) and not ATTACH_REF.fullmatch(f"({x})")]  # "(첨부)" is not an 지시
    if inst:
        d.instructions = ", ".join(inst)
    return d


def expand_mock_rounds(text: str) -> List[str]:
    """Expand explicit mock-exam round ranges/lists into one task line per round."""
    if not text or not MOCK.search(text) or MOCK_REVIEW.search(text):
        return [text] if text else []
    range_match = MOCK_ROUND_RANGE.search(text)
    if range_match:
        start, end = int(range_match.group(1)), int(range_match.group(2))
        if start > 0 and start <= end and end - start <= 30:
            return [text[:range_match.start()] + f"{round_no}회" + text[range_match.end():] for round_no in range(start, end + 1)]
    tokens = list(MOCK_ROUND_TOKEN.finditer(text))
    rounds = list(dict.fromkeys(int(m.group(1)) for m in tokens))
    if len(rounds) > 1:
        prefix, suffix = text[:tokens[0].start()], text[tokens[-1].end():]
        return [prefix + f"{round_no}회" + suffix for round_no in rounds]
    return [text]


def parse_list(text: str) -> Optional[List[Draft]]:
    lines = [l for l in (text or "").splitlines()]
    if not is_listish(lines):
        return None
    marked = [bool(BULLET.match(KAKAO_PREFIX.sub("", l)) and BULLET.match(KAKAO_PREFIX.sub("", l)).end()) for l in lines]
    any_marked = any(marked)
    out = []
    for l, mk in zip(lines, marked):
        if not l.strip() or KAKAO_DATE_LINE.match(l.strip()):
            continue
        if any_marked and not mk:
            continue  # 인사말·머리말 ("이번주 숙제야~")
        d = parse_line(l)
        if d:
            out.append(d)
    return out or None


# ---------------------------------------------------------------- matching


def norm(s: str) -> str:
    return re.sub(r"[\s·\-_()\[\]]", "", (s or "").lower()).replace("ⅰ", "1").replace("ⅱ", "2").replace("Ⅰ", "1").replace("Ⅱ", "2")


def best_textbook(text: str, books: List[dict]) -> Tuple[Optional[dict], float]:
    """books: [{id, title, short_title, role}]. Exact name inside the text wins; else fuzzy."""
    nt = norm(text)
    best, score = None, 0.0
    for b in books:
        for name in filter(None, (b.get("title"), b.get("short_title"))):
            nn = norm(name)
            if not nn:
                continue
            if nn in nt:
                sc = 1.0 + len(nn) / 100  # longer exact names win (수특 수1 vs 수특)
            else:
                sc = SequenceMatcher(None, nn, nt[: max(len(nn) + 4, 8)]).ratio()
            if sc > score:
                best, score = b, sc
    return best, score


STOP = {"풀기", "풀이", "실전", "다시", "보기", "시험", "치기", "응시", "과제"}


def best_exam(text: str, exams: List[dict]) -> Tuple[Optional[dict], float]:
    nt = norm(text)
    round_match = MOCK_ROUND_TOKEN.search(text or "")
    if round_match:
        round_no = int(round_match.group(1))
        same_round = [e for e in exams if any(int(m.group(1)) == round_no for m in MOCK_ROUND_TOKEN.finditer(e.get("title", "")))]
        if len(same_round) == 1:
            return same_round[0], 1.0
        exact_round_title = [e for e in same_round if norm(e.get("title", "")) and norm(e["title"]) in nt]
        if len(exact_round_title) == 1:
            return exact_round_title[0], 1.0
        # A round number is a strong identifier. Avoid fuzzy-matching it to a different year/round.
        return None, 0.0
    words = [norm(w) for w in re.split(r"\s+", text or "") if len(norm(w)) >= 2 and norm(w) not in STOP]
    best, score = None, 0.0
    for e in exams:
        ne = norm(e.get("title", ""))
        if not ne:
            continue
        if ne in nt or nt in ne:
            sc = 1.0
        else:
            sc = SequenceMatcher(None, ne, nt).ratio()
            if words:
                hit = sum(1 for w in words if w in ne) / len(words)
                sc = max(sc, 0.85 * hit)
        if sc > score:
            best, score = e, sc
    return best, score


def similar(a: str, b: str) -> float:
    return SequenceMatcher(None, norm(a), norm(b)).ratio()


# ---------------------------------------------------------------- AIMON 2.1: one box for text + files

NEXT_LESSON = re.compile(r"다음\s*(?:수업|시간|레슨|번\s*수업)\s*(?:전까지|전에|전|까지|때까지|때)?")
WEEK_END = re.compile(r"(?:이번\s*)?주말\s*까지|이번\s*주\s*(?:안에|까지|중)")
ATTACH_REF = re.compile(r"\(?\s*첨부\s*(?:파일|한\s*(?:파일|pdf|자료|거))?\s*\)?|파일\s*(?:참고|첨부)|\(\s*파일\s*\)|pdf\s*(?:참고|풀기)?", re.I)
PAST_REF = re.compile(r"틀린\s*(?:문제|거|것|문항)|오답|저번|지난\s*(?:번|주|수업|시간)|못\s*푼|다시\s*풀")
JOIN = re.compile(r"\S(?:이랑|랑|하고)\s|\s(?:그리고|및)\s|\s/\s")
# "풀어오고 … 정리해와": two jobs joined by a verb, even when one has a page range
VERB_JOIN = re.compile(r"(?:오|하|풀|보|쓰|외우|읽|정리하|채점하)고\s+\S+.*(?:와|해|하기|풀기|오기|줘)")
FILLER = re.compile(r"(전부|모두|다들|다\b|전체|싹|풀어\s*오기|풀어\s*와|풀어오기|해\s*오기|해오기|해\s*와|제출|하기|까지|마감|숙제|과제|[.,!~ ])+")
GENERIC_FILE = re.compile(r"^(scan|img|image|kakaotalk|screenshot|스크린샷|문서|document|untitled|제목\s*없음|새\s*파일|file|photo|사진|pdf)?[\s_\-]*\d*$", re.I)


def resolve_due_ctx(text: str, today: date, next_lesson: Optional[datetime]) -> Tuple[Optional[datetime], Optional[str]]:
    """resolve_due, plus "다음 수업 전까지" (the student's next lesson on the calendar) and "이번 주까지"."""
    if not text:
        return None, None
    if NEXT_LESSON.search(text):
        return (next_lesson, "다음 수업 전") if next_lesson else (None, "다음 수업 전")
    due, word = resolve_due(text, today)
    if due is None and WEEK_END.search(text):
        sunday = today + timedelta(days=(6 - today.weekday()) % 7)
        return datetime.combine(sunday, time(22, 0), tzinfo=KST), "이번 주까지"
    return due, word


def has_due_words(s: str) -> bool:
    return bool(NEXT_LESSON.search(s) or WEEK_END.search(s) or DUE_PHRASE.search(s))


REGISTER_CMD = re.compile(r"(?:숙제|과제)\s*(?:로|으로)?\s*(?:등록|내\s*줘|줘|올려)|(?:으로|로)\s*등록|^(?:첨부(?:한)?\s*)?(?:pdf|파일|자료)(?:\s*(?:전부|다|모두))?\s*(?:등록|올려)", re.I)


def command_only(s: str) -> bool:
    """"첨부한 PDF 윤지 숙제로 등록": says what to do with the files, is not a homework itself."""
    d = parse_line(s)
    return bool(REGISTER_CMD.search(s)) and len(s) <= 40 and not (d and (d.page_from or d.problems or d.fix_no))


def due_only(s: str) -> bool:
    """A line that only says when ("다음 수업 전까지", "전부 금요일까지 풀어오기"): it sets the due for every row."""
    if not has_due_words(s):
        return False
    rest = NEXT_LESSON.sub(" ", s)
    rest = WEEK_END.sub(" ", rest)
    rest = DUE_PHRASE.sub(" ", rest)
    rest = re.sub(r"(다음\s*주|이번\s*주|담주|[월화수목금토일]요일|오늘|내일|모레|\d{1,2}\s*[/.월]\s*\d{1,2}\s*일?|(?:오전|오후|밤|저녁)?\s*\d{1,2}\s*시(?:\s*반)?)", " ", rest)
    return not FILLER.sub("", rest).strip()


def is_ambiguous(d: "Draft", line: str) -> bool:
    """Lines the parser should hand to AI: several jobs in one line with no range to anchor them, or long prose."""
    anchored = d.page_from or d.problems or d.kind in ("FIX", "PATCH") or d.fix_no
    if VERB_JOIN.search(line):
        return True
    if JOIN.search(" " + line + " ") and not anchored:
        return True
    return len(clean_line(line)) > 45 and not anchored


@dataclass
class LineRead:
    drafts: List["Draft"]
    ambiguous: List[str]  # lines (in order) for AI
    order: List[Tuple[str, int]]  # ("p", index in drafts) | ("a", index in ambiguous)
    common_due: Optional[str]  # text of a due-only line
    skipped: List[str]  # name lines etc.


COMMA_SPLIT = re.compile(r"\s*[,，、]\s+|\s+[,，、]\s*|\s*[,，、]\s*(?=[가-힣])")


def read_lines(text: str, skip_words: Optional[List[str]] = None) -> Optional[LineRead]:
    """Short lines, one homework each (no bullets needed). None for prose paragraphs (→ AI as before)."""
    lines = [l.strip() for l in (text or "").splitlines() if l.strip() and not KAKAO_DATE_LINE.match(l.strip())]
    if not lines or len(lines) > 40 or any(len(clean_line(l)) > 120 for l in lines):
        return None
    if len(lines) == 1 and len(clean_line(lines[0])) > 60 and not BULLET.match(lines[0]):
        return None
    skip = {norm(w) for w in (skip_words or []) if w}
    out = LineRead([], [], [], None, [])
    split: List[str] = []
    for l in lines:
        # "올림포스 오답 마무리, 3회 모의고사 오답 하기, 5회 모의고사 풀기": one job per comma, but "1, 3, 5번" stays whole
        segs = [x.strip() for x in COMMA_SPLIT.split(l) if x.strip()]
        if len(segs) >= 2 and all(len(x) >= 3 and re.search(r"[가-힣]{2}", x) for x in segs):
            split.extend(segs)
        else:
            split.append(l)
    lines = split
    for l in lines:
        c = clean_line(l)
        if not c:
            continue
        if norm(c) in skip or norm(re.sub(r"(에게|한테|이|은|는|의)$", "", c)) in skip:
            out.skipped.append(c)
            continue
        if due_only(c):
            out.common_due = out.common_due or c
            continue
        if command_only(c):
            out.skipped.append(c)
            if has_due_words(c):
                out.common_due = out.common_due or c
            continue
        d = parse_line(l)
        if d is None:
            continue
        d.extra["attach_ref"] = bool(ATTACH_REF.search(c))
        if d.extra["attach_ref"] and d.instructions:
            d.instructions = ", ".join(x for x in d.instructions.split(", ") if not ATTACH_REF.fullmatch(x.strip()) and not ATTACH_REF.search(f"({x})")) or None
        d.extra["past_ref"] = bool(PAST_REF.search(c))
        if NEXT_LESSON.search(c) or WEEK_END.search(c):
            d.due_text = c
        if is_ambiguous(d, c):
            out.order.append(("a", len(out.ambiguous)))
            out.ambiguous.append(c)
        else:
            out.order.append(("p", len(out.drafts)))
            out.drafts.append(d)
    if not out.order and not out.common_due and not out.skipped:
        return None
    return out


def parse_filename(name: str) -> Tuple[Draft, bool]:
    """과제 from a file name alone: "FIX_07_미분.pdf" → FIX 07 · 미분. Returns (draft, generic name?)."""
    stem = re.sub(r"\.[A-Za-z0-9]{1,5}$", "", name or "").strip()
    spaced = re.sub(r"[_\-.+]+", " ", stem)
    spaced = re.sub(r"\s{2,}", " ", spaced).strip()
    generic = bool(GENERIC_FILE.match(spaced.replace(" ", ""))) or not re.search(r"[가-힣A-Za-z]{2,}", spaced)
    m = re.match(r"^(FIX|PATCH|픽스|패치)\s*#?\s*(\d{1,3})?\s*(.*)$", spaced, re.I)
    if m:
        kind = "FIX" if m.group(1).upper() in ("FIX", "픽스") else "PATCH"
        topic = m.group(3).strip()
        d = Draft(title=topic or kind, kind=kind, fix_no=int(m.group(2)) if m.group(2) else None, raw=name)
        d.extra["topic"] = topic or None
        return d, False
    soft = re.sub(r"\s{2,}", " ", re.sub(r"[_+]+", " ", stem)).strip()  # keep "p42-51" whole
    d = parse_line(soft) or Draft(title=soft or name, raw=name)
    if d.kind == "mock":  # a PDF to solve is homework; 등록된 모의고사로 낼 때만 mock
        d.kind = "basic"
        d.mock_name = None
    d.title = soft or name
    d.due_text = None
    d.extra["topic"] = soft or None
    return d, generic
