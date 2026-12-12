"""Demo data for AIMON 2.0, laid out around the current week.

    python seed_v2.py                    # first student in math_students
    python seed_v2.py --phone 01011112222

Skips a student who already has 2.0 lessons, so it is safe to run twice.
"""

import argparse
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo




from ..models import Student
from ..models_v2 import Assignment, Exam, Lesson, LessonFeedback, ScheduleItem

KST = ZoneInfo("Asia/Seoul")


def at(d: date, hh: int, mm: int = 0) -> datetime:
    return datetime.combine(d, time(hh, mm), KST).astimezone(timezone.utc)


def seed_student(db, student: Student) -> None:
    if db.query(Lesson).filter(Lesson.student_id == student.id).first():
        print(f"{student.name}: 이미 2.0 데이터가 있어서 건너뜀")
        return

    today = datetime.now(KST).date()
    monday = today - timedelta(days=today.weekday())

    # Weekly timetable
    for wd in range(5):
        db.add(ScheduleItem(student_id=student.id, kind="school", title="학교", note="7교시" if wd % 2 else "6교시",
                            weekday=wd, start_time=time(8, 0), end_time=time(16, 30)))
    db.add(ScheduleItem(student_id=student.id, kind="academy", title="영어 학원", note="수능 독해반",
                        weekday=2, start_time=time(19, 0), end_time=time(21, 0)))
    db.add(ScheduleItem(student_id=student.id, kind="self", title="오답 복습", note="FIX 다시 풀기",
                        weekday=today.weekday(), start_time=time(21, 0), end_time=time(22, 30)))

    past = Lesson(student_id=student.id, starts_at=at(today - timedelta(days=3), 14), ends_at=at(today - timedelta(days=3), 16),
                  subject="수학Ⅰ", title="삼각함수의 그래프", session_no=6,
                  topics="평행이동과 대칭, 주기와 최댓값", materials="PATCH 05, 수능특강 38–41쪽")
    now_lesson = Lesson(student_id=student.id, starts_at=at(today, 18), ends_at=at(today, 20),
                        subject="수학Ⅰ", title="삼각방정식과 부등식", session_no=7)
    nxt = Lesson(student_id=student.id, starts_at=at(today + timedelta(days=3), 18), ends_at=at(today + timedelta(days=3), 20),
                 subject="수학Ⅰ", title="삼각함수의 활용", session_no=8)
    older = Lesson(student_id=student.id, starts_at=at(today - timedelta(days=7), 14), ends_at=at(today - timedelta(days=7), 16),
                   subject="수학Ⅰ", title="지수·로그 계산", session_no=5)
    db.add_all([past, now_lesson, nxt, older])
    db.flush()

    db.add(LessonFeedback(
        lesson_id=past.id, understanding=4,
        good="주기와 최댓값은 이제 ==그래프 안 그리고도 바로== 나와. 오늘 이 유형 12문제는 다 맞았어.",
        fix="y = sin(2x + π/3)에서 이동량을 ~~π/3~~으로 읽는 실수가 세 번 나왔어. 항상 ==2(x + π/6)로 먼저 묶고== 읽기. FIX 07에 같은 유형 여섯 문제 넣어 뒀어.",
        wrong_items="4,9,13", wrong_note="FIX 07에 들어 있어요",
        next_prep="다음엔 삼각방정식과 부등식. 단위원 그리는 연습을 미리 해 오면 좋아.",
    ))

    db.add_all([
        Assignment(student_id=student.id, lesson_id=past.id, title="FIX 07 삼각함수 그래프 오답 교정",
                   description="6문항을 풀이 과정까지 써서 올려 주세요.", due_at=at(today, 18)),
        Assignment(student_id=student.id, lesson_id=older.id, title="PATCH 03 지수·로그 계산",
                   due_at=at(today - timedelta(days=4), 18), status="resubmit",
                   teacher_memo="12번은 풀이 과정까지 써서 다시 올려줘.",
                   submitted_at=at(today - timedelta(days=4), 17, 20), reviewed_at=at(today - timedelta(days=2), 22, 10)),
        Assignment(student_id=student.id, lesson_id=past.id, title="수능특강 수학Ⅱ 42–51쪽",
                   due_at=at(today + timedelta(days=1), 18)),
        Assignment(student_id=student.id, lesson_id=older.id, title="PATCH 04 로그함수 활용",
                   due_at=at(today - timedelta(days=2), 18)),
    ])
    db.add(Exam(student_id=student.id, title="기말고사", date=today + timedelta(days=16)))
    db.add(ScheduleItem(student_id=student.id, kind="exam", title="주간 모의고사", note="수학 30문항, 점수는 월요일에 올라와요",
                        date=monday + timedelta(days=5), start_time=time(10, 0), end_time=time(11, 40)))
    db.commit()
    print(f"{student.name}: 2.0 데모 데이터 추가 완료")


