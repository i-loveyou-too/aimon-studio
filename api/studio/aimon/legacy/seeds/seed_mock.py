"""Demo 모의고사 data: two papers, results for one student, one sitting waiting for the teacher.

    python seed_mock.py                    # first student in math_students
    python seed_mock.py --phone 01011112222

Skips a student who already has 모의고사 records, so it is safe to run twice.
"""

import argparse
import json
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo





from ..models import Student
from ..models_mock import MockAttempt, MockExam, MockNote, MockQuestion, MockTask
from ..models_v2 import Assignment

KST = ZoneInfo("Asia/Seoul")

UNITS = {
    3: "지수와 로그", 5: "지수와 로그", 7: "삼각함수의 그래프", 9: "삼각함수의 그래프", 11: "수열의 합",
    13: "삼각함수의 활용", 15: "수열의 귀납적 정의", 4: "함수의 극한", 6: "미분계수", 8: "도함수의 활용",
    10: "정적분", 12: "도함수의 활용", 14: "정적분의 활용", 20: "도함수의 활용", 21: "수열의 귀납적 정의",
    22: "정적분의 활용", 23: "순열과 조합", 25: "확률의 뜻", 27: "조건부확률", 28: "이산확률분포",
    29: "조건부확률", 30: "통계적 추정",
}


def paper(title, kind, held_on, shift, elective, cuts=None, public=None):
    exam = MockExam(title=title, kind=kind, held_on=held_on, elective=elective,
                    grade_cuts=",".join(map(str, cuts)) if cuts else None)
    for no in range(1, 31):
        short = 16 <= no <= 22 or no >= 29
        pts = 2 if no in (1, 2, 23) else (4 if no in (9, 10, 11, 12, 13, 14, 15, 20, 21, 22, 28, 29, 30) else 3)
        area = "확률과 통계" if no >= 23 else ("수학Ⅰ" if no % 2 else "수학Ⅱ")
        exam.questions.append(MockQuestion(
            no=no, form="short" if short else "choice", points=pts, area=area, unit=UNITS.get(no),
            answer=str((no * 7 + shift) % 90 + 5) if short else str((no + shift) % 5 + 1),
            public_rate=(public or {}).get(no),
        ))
    return exam


def answers_for(exam, wrong):
    out = {}
    for q in exam.questions:
        if q.no in wrong:
            out[str(q.no)] = "1" if q.answer != "1" else "2"
        else:
            out[str(q.no)] = q.answer
    return json.dumps(out)


def seed(db, student):
    if db.query(MockAttempt).filter(MockAttempt.student_id == student.id).first():
        print(f"{student.name}: 이미 모의고사 기록이 있어서 건너뜀")
        return
    now = datetime.now(timezone.utc)
    today = now.astimezone(KST).date()

    june = db.query(MockExam).filter(MockExam.title == "2025 6월 평가원").first() or paper(
        "2025 6월 평가원", "official", today.replace(year=today.year - 1, month=6, day=4), 1, "확률과 통계",
        cuts=[88, 80, 71, 61, 50, 38, 27, 18], public={14: 31, 15: 12, 21: 9, 22: 4, 29: 18, 30: 3, 13: 62, 7: 81},
    )
    sil1 = db.query(MockExam).filter(MockExam.title == "실전 모의고사 1회").first() or paper(
        "실전 모의고사 1회", "class", today - timedelta(days=16), 3, "확률과 통계")
    sil2 = db.query(MockExam).filter(MockExam.title == "실전 모의고사 2회").first() or paper(
        "실전 모의고사 2회", "class", today - timedelta(days=4), 4, "확률과 통계")
    db.add_all([june, sil1, sil2])
    db.flush()

    def hand(exam, due_days, note_mode="required"):
        a = Assignment(student_id=student.id, title=exam.title, due_at=now + timedelta(days=due_days))
        db.add(a)
        db.flush()
        db.add(MockTask(assignment_id=a.id, exam_id=exam.id, result_modes="answers,files", note_mode=note_mode,
                        note_scope="wrong", result_due_at=now + timedelta(days=due_days),
                        note_due_at=now + timedelta(days=due_days) if note_mode != "none" else None))
        return a

    # 1) 6월 평가원: confirmed and shared, three weeks ago
    a1 = hand(june, -20, note_mode="none")
    t1 = now - timedelta(days=21)
    db.add(MockAttempt(exam_id=june.id, student_id=student.id, assignment_id=a1.id,
                       answers=answers_for(june, {14, 15, 21, 22, 29, 30, 13}), percentile=78, minutes=100,
                       status="confirmed", result_submitted_at=t1, final_score=100 - 7 * 4, final_grade=3,
                       confirmed_at=t1, confirmed_by="림쌤", is_shared=True, shared_at=t1,
                       teacher_note="4점 고난도에서 ==시간이 모자랐어==. 15, 22, 30은 버리고 14, 21부터 잡자."))
    a1.status, a1.submitted_at, a1.reviewed_at = "done", t1, t1

    # 2) 실모 1회: confirmed and shared, this week
    a2 = hand(sil1, -6)
    t2 = now - timedelta(days=6)
    at2 = MockAttempt(exam_id=sil1.id, student_id=student.id, assignment_id=a2.id,
                      answers=answers_for(sil1, {14, 21, 29}), minutes=96, status="confirmed",
                      result_submitted_at=t2, note_submitted_at=t2, final_score=88, confirmed_at=t2,
                      confirmed_by="림쌤", is_shared=True, shared_at=t2,
                      teacher_note="14번 계산 실수, 21번 발상. ==시간 배분은 지난번보다 좋아졌어==.")
    db.add(at2)
    db.flush()
    db.add_all([
        MockNote(attempt_id=at2.id, no=14, cause="calc", error_point="a₃ 구할 때 부호를 바꿔 씀", retry="ok",
                 teacher_check="==대입 전에 부호표== 먼저"),
        MockNote(attempt_id=at2.id, no=21, cause="concept", first_try="그래프를 그려 보려다 시간 다 씀",
                 right_way="a_{n+1}을 n으로 나눠 홀짝 경우 나누기", retry="help"),
        MockNote(attempt_id=at2.id, no=29, cause="reading", error_point="'적어도 하나'를 여사건으로 안 봄", retry="ok"),
    ])
    a2.status, a2.submitted_at, a2.reviewed_at = "done", t2, t2

    # 3) 실모 2회: handed in yesterday, waiting for the teacher
    a3 = hand(sil2, 2)
    t3 = now - timedelta(days=1)
    at3 = MockAttempt(exam_id=sil2.id, student_id=student.id, assignment_id=a3.id,
                      answers=answers_for(sil2, {21, 28, 30}), minutes=92, status="submitted",
                      result_submitted_at=t3, note_submitted_at=t3)
    db.add(at3)
    db.flush()
    db.add_all([
        MockNote(attempt_id=at3.id, no=21, cause="concept", error_point="또 홀짝 안 나눔", retry="help"),
        MockNote(attempt_id=at3.id, no=28, cause="time", error_point="10분 남기고 풀기 시작"),
        MockNote(attempt_id=at3.id, no=30, cause="time"),
    ])
    a3.status, a3.submitted_at = "submitted", t3
    db.commit()
    print(f"{student.name}: 모의고사 3개(공개 2, 확인 대기 1) 넣음")


