"""AIMON 2.1 — what a teacher's sentence asks for, read without AI.

"윤지 숙제 전부 내일까지 연장", "예서 일품 숙제 취소해줘", "방금 올린 패치 주리한테도 줘" …
Only the intent and its words are read here; which homework they mean is resolved against the DB
in v2_assist. Nothing is executed from this module.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

# ---------------------------------------------------------------- students

PARTICLE = r"(?:이)?(?:한테|에게|랑|하고|의|네|꺼|거|가|는|은|도)?(?:도|는|가)?"


def find_students(text: str, roster: List[dict]) -> List[Tuple[dict, int]]:
    """roster: [{id, name}]. Full names first, then given names (정윤지 → 윤지). Returns (student, position)."""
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
            if any(a < span[1] and span[0] < b for a, b in taken):
                continue
            if any(x[0]["id"] == s["id"] for x in found):
                taken.append(span)
                continue
            taken.append(span)
            found.append((s, m.start()))
    # a given name shared by two students is ambiguous: keep both, the caller asks
    found.sort(key=lambda x: x[1])
    return found


# ---------------------------------------------------------------- intents

ROUTE_LESSON_CHANGE = re.compile(r"수업.*(?:변경|옮겨|옮기|바꿔|바꾸|미뤄|당겨|취소|휴강|보강)|(?:[월화수목금토일]요일|내일|모레)\s*(?:오전|오후|저녁|밤)?\s*\d{1,2}\s*시(?:\s*반)?\s*(?:으로|로)\s*(?:변경|옮|바꿔|이동)?")
ROUTE_LESSON_NOTE = re.compile(r"수업\s*(?:했|함|진행|끝|마쳤)|(?:오늘|어제).*(?:했어|했음|진도|나갔)")
ROUTE_MOCK = re.compile(r"(?:모의고사|모고|모평|학평|실모).*(?:틀림|틀렸|맞음|맞았|점수|\d+\s*점|등급)|(?:공통|확통|미적|기하)\s*\d+\s*개\s*틀")

DUE_VERB = re.compile(r"연장|미뤄|미루|늦춰|당겨|마감.*(?:바꿔|변경|옮겨)|까지로|로\s*바꿔")
CANCEL = re.compile(r"취소")
DELETE = re.compile(r"삭제|지워|지우")
HIDE = re.compile(r"숨겨|숨기|안\s*보이게")
UNHIDE = re.compile(r"다시\s*보이게|숨김\s*(?:해제|풀)")
PRIORITY_OFF = re.compile(r"중요\s*(?:표시)?\s*(?:빼|해제|풀어|없애|취소)")
PRIORITY_ON = re.compile(r"중요\s*(?:표시|체크|해|로)|중요하게|별표|우선\s*(?:표시|으로)")
GIVE_TO = re.compile(r"(?:한테|에게)\s*도?\s*(?:줘|주|내|내줘|보내|복제|배정)|(?:에게|한테)도")
REPEAT = re.compile(r"(?:그대로|똑같이|똑같은\s*걸?)\s*(?:한\s*번\s*더|다시|또)|한\s*번\s*더\s*(?:내|줘|주)")
REPLACE_FILE = re.compile(r"(?:파일|자료|pdf).*(?:교체|바꿔|바꾸|갈아)", re.I)

SCOPE_RECENT = re.compile(r"방금|아까|이번|이거|이\s*숙제|이\s*과제|그거|최근|마지막")
SCOPE_LAST_LESSON = re.compile(r"지난\s*(?:수업|시간)|저번\s*(?:수업|시간)")
SCOPE_ALL = re.compile(r"전부|모두|모든|싹|다\s|전체")
RELATIVE_DAYS = re.compile(r"(하루|이틀|사흘|나흘|일주일|한\s*주|\d{1,2}\s*일)\s*(?:더|씩)?\s*(?:연장|미뤄|늦춰|더)")
KIND_WORDS = {"PATCH": re.compile(r"패치|patch", re.I), "FIX": re.compile(r"픽스|fix", re.I), "mock": re.compile(r"모의고사|모고|모평|실모")}

NOISE = re.compile(
    r"숙제|과제|전부|모두|모든|전체|방금|아까|이번|최근|마지막|지난|저번|수업|시간|올린|낸|준|그대로|똑같이|한\s*번\s*더|다시|"
    r"연장|미뤄|미루|늦춰|당겨|마감|까지로|까지|취소|삭제|지워|숨겨|중요|표시|해줘|해\s*줘|줘|주세요|해주세요|하기|좀|"
    r"파일|자료|교체|바꿔|으로|로|도|한테|에게|이거|그거|[.,!?~]"
)


STOP_ONE = {"다", "좀", "걍", "그", "이", "저", "것", "거", "꺼", "애", "얘", "번", "개", "더", "또", "한", "랑"}


@dataclass
class Intent:
    kind: str  # register | due | cancel | delete | hide | unhide | priority | duplicate | repeat | replace_files | route
    route: Optional[str] = None  # lesson_change | lesson_note | mock_result
    priority: Optional[str] = None
    relative_days: Optional[int] = None
    scope: str = "keyword"  # recent | last_lesson | all | keyword
    kinds: List[str] = field(default_factory=list)
    words: List[str] = field(default_factory=list)  # left-over words to match titles/교재


def _days(word: str) -> Optional[int]:
    w = word.replace(" ", "")
    table = {"하루": 1, "이틀": 2, "사흘": 3, "나흘": 4, "일주일": 7, "한주": 7}
    if w in table:
        return table[w]
    m = re.match(r"(\d{1,2})일", w)
    return int(m.group(1)) if m else None


def read_intent(text: str, has_files: bool = False, names: Optional[List[str]] = None) -> Intent:
    t = " " + (text or "").strip() + " "
    one_line = len([l for l in (text or "").splitlines() if l.strip()]) <= 1
    if one_line and ROUTE_MOCK.search(t):
        return Intent("route", route="mock_result")
    if one_line and ROUTE_LESSON_CHANGE.search(t) and not re.search(r"숙제|과제", t):
        return Intent("route", route="lesson_change")
    if one_line and ROUTE_LESSON_NOTE.search(t) and not re.search(r"숙제|과제|풀기|풀어", t):
        return Intent("route", route="lesson_note")

    kind = None
    it = Intent("register")
    if one_line:
        if has_files and REPLACE_FILE.search(t):
            kind = "replace_files"
        elif PRIORITY_OFF.search(t):
            kind, it.priority = "priority", "normal"
        elif PRIORITY_ON.search(t):
            kind, it.priority = "priority", "high"
        elif UNHIDE.search(t):
            kind = "unhide"
        elif GIVE_TO.search(t):
            kind = "duplicate"
        elif REPEAT.search(t):
            kind = "repeat"
        elif DELETE.search(t):
            kind = "delete"
        elif HIDE.search(t):
            kind = "hide"
        elif CANCEL.search(t):
            kind = "cancel"
        elif DUE_VERB.search(t):
            kind = "due"
    if kind is None:
        return it
    it.kind = kind
    rel = RELATIVE_DAYS.search(t)
    if rel and kind == "due":
        it.relative_days = _days(rel.group(1))
    if SCOPE_LAST_LESSON.search(t):
        it.scope = "last_lesson"
    elif SCOPE_RECENT.search(t):
        it.scope = "recent"
    elif SCOPE_ALL.search(t):
        it.scope = "all"
    it.kinds = [k for k, rx in KIND_WORDS.items() if rx.search(t)]
    rest = t
    for n in sorted(names or [], key=len, reverse=True):
        rest = re.sub(re.escape(n) + r"[가-힣]{0,3}", " ", rest)
    for rx in KIND_WORDS.values():
        rest = rx.sub(" ", rest)
    rest = re.sub(r"(?:다음\s*수업\s*전|다음\s*수업|[월화수목금토일]요일|오늘|내일|모레|다음\s*주|이번\s*주|\d{1,2}\s*[/.월]\s*\d{1,2}\s*일?|\d+\s*(?:일|시|분)|하루|이틀|사흘|일주일)", " ", rest)
    rest = NOISE.sub(" ", rest)
    it.words = [w for w in re.split(r"\s+", rest) if w and w not in STOP_ONE and (len(w) >= 2 or re.fullmatch(r"[가-힣]", w))][:4]
    return it
