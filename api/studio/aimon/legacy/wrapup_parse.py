"""AIMON 2.1 — 수업 마무리 글을 리포트 칸, 비공개 메모, 숙제로 나누기 (AI 없이).

What the teacher writes after a lesson, in any order:

    진도: 정적분의 활용 (넓이)
    잘한 점: 그래프 먼저 그리는 습관 생김
    아쉬운 점 - 절댓값 구간 나누기 실수
    숙제
    - 올림포스 82~86쪽
    - 패치 05 전체 풀기 (첨부)
    다음 수업: 속도와 거리
    메모: 어머님이 기말 범위 문의하심
    이해도 4

A label needs a colon / dash / brackets, or stands alone on its line as a heading for the lines
under it. Unlabeled lines that look like homework (쪽, 번, FIX/PATCH, 풀기, 까지 …) become homework;
anything else is left for AI (or, without AI, goes to 오늘 수업 so nothing is lost).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional

from . import assign_parse as P
FIELDS = ("topics", "good", "fix", "next_prep", "private_memo")

# order matters: the first label that matches the start of a line wins
LABELS = [
    ("private_memo", r"비공개(?:\s*메모)?|관리자\s*메모|내\s*메모|메모|상담|학부모\s*(?:상담|통화|연락)|부모님\s*(?:상담|통화|연락)"),
    ("homework", r"숙제|과제|hw"),
    ("next_prep", r"다음\s*(?:수업|시간|번)(?:\s*(?:계획|준비|예정|할\s*것))?|다음에|예습|계획"),
    ("good", r"잘한\s*(?:점|것)?|칭찬(?:할\s*점)?|좋았던\s*(?:점)?|좋은\s*점|good"),
    ("fix", r"아쉬운\s*(?:점)?|보완(?:할\s*점)?|부족한\s*(?:점)?|고칠\s*(?:점)?|약점|실수|fix"),
    ("topics", r"진도|오늘\s*(?:수업|진도|한\s*것|배운\s*것|내용)?|배운\s*(?:것|내용)|수업\s*내용|다룬\s*(?:것|내용)|수업"),
    ("understanding", r"이해도"),
    ("wrong", r"틀린\s*(?:문항|번호|문제)|오답\s*번호"),
]
BULLET = r"^\s*(?:[-*•·]|\d{1,2}[.)])?\s*"
LABEL_LINE = [(k, re.compile(BULLET + r"[\[【(]?\s*(?:" + rx + r")\s*[\]】)]?\s*(?:[:：\-–]\s*|\s*$)(.*)$", re.I)) for k, rx in LABELS]
UNDERSTANDING = re.compile(BULLET + r"이해도\s*[:：\-]?\s*([1-5])(?:\s*(?:/\s*5|점))?\s*$")
WRONG = re.compile(BULLET + r"(?:틀린\s*(?:문항|번호|문제)|오답\s*번호)\s*[:：\-]?\s*((?:\d{1,3}\s*(?:번)?\s*[,·/ ]*\s*)+)$")
# Never put these in the 공개 리포트 by guess: 상담, 가정·건강, 부모님 이야기 …
SENSITIVE = re.compile(r"상담|어머님|아버님|어머니|아버지|부모님|학부모|엄마|아빠|가정|집안|건강|병원|아파|결석|학원비|수업료|비용|입금")
HOMEWORKISH = re.compile(r"풀기|풀어\s*(?:오기|와|오|올\s*것)|해\s*(?:오기|와|올\s*것)|해오기|제출|외우기|외워\s*와|까지|정리해\s*와|오답노트")


@dataclass
class Split:
    fields: Dict[str, List[str]] = field(default_factory=lambda: {k: [] for k in FIELDS})
    understanding: Optional[int] = None
    wrong_items: List[str] = field(default_factory=list)
    homework: List[str] = field(default_factory=list)
    loose: List[str] = field(default_factory=list)  # unlabeled, not homework: for AI

    def text(self, key: str) -> str:
        return "\n".join(x for x in self.fields[key] if x).strip()


def looks_homework(line: str) -> bool:
    s = P.clean_line(line)
    if not s:
        return False
    if P.FIXPATCH.search(s) or P.PROBLEMS.search(s) or P.PAGES.search(s) or P.PAGES_P.search(s) or P.PAGE_ONE.search(s):
        return True
    return bool(HOMEWORKISH.search(s)) and len(s) <= 60


def _label(line: str):
    for key, rx in LABEL_LINE:
        m = rx.match(line)
        if m:
            return key, m.group(1).strip()
    return None, None


def split(text: str) -> Split:
    out = Split()
    section: Optional[str] = None
    for raw in (text or "").splitlines():
        line = raw.rstrip()
        if not line.strip():
            section = None  # a blank line ends a heading's section
            continue
        mu, mw = UNDERSTANDING.match(line), WRONG.match(line)
        if mu:
            out.understanding = int(mu.group(1))
            section = None
            continue
        if mw:
            out.wrong_items += re.findall(r"\d{1,3}", mw.group(1))
            section = None
            continue
        key, rest = _label(line)
        if key == "understanding":
            m = re.search(r"[1-5]", rest or line)
            out.understanding = int(m.group()) if m else out.understanding
            section = None
            continue
        if key == "wrong":
            out.wrong_items += re.findall(r"\d{1,3}", rest or "")
            section = None
            continue
        if key is not None:
            section = key
            if rest:
                (out.homework if key == "homework" else out.fields[key]).append(rest)
            continue
        if section == "homework":
            out.homework.append(line.strip())
        elif section is not None:
            # Preserve teacher-authored list markers and numbering in report prose.
            out.fields[section].append(line.strip())
        elif looks_homework(line):
            out.homework.append(line.strip())
        else:
            out.loose.append(line.strip())
    out.wrong_items = list(dict.fromkeys(out.wrong_items))
    return out
