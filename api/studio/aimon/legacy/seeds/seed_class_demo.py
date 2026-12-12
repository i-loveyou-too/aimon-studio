"""AIMON 2.x seed_class_demo, carried over: a CLASS demo student with submissions, FIX/PATCH, a mock with files,
a wrapped class session and one published board version. Runs on the records session (see studio.aimon.demo)."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .. import models, models_class, models_mock, models_plus, models_v2


def seed(db) -> None:
    asset = Path(__file__).with_name("demo_assets")
    solution = (asset / "student_solution.pdf").read_bytes()
    photo = (asset / "student_photo.png").read_bytes()
    paper = (asset / "mock_paper.pdf").read_bytes()
    explanation = (asset / "mock_solution.pdf").read_bytes()
    now = datetime.now(timezone.utc)
    mark = "AIMON CLASS DEMO · "
    created: list[str] = []
    student = db.query(models.Student).filter(models.Student.phone == "01000009001").first()
    if student is None:
        student = models.Student(name="AIMON CLASS 데모", phone="01000009001", grade="고3")
        db.add(student); db.flush(); created.append("student")
    elif student.name != "AIMON CLASS 데모":
        raise RuntimeError("Reserved demo phone belongs to another student")

    def assignment(suffix: str, status: str, due_days: int):
        title = mark + suffix
        row = db.query(models_v2.Assignment).filter(models_v2.Assignment.student_id == student.id,
            models_v2.Assignment.title == title).first()
        if row is None:
            row = models_v2.Assignment(student_id=student.id, title=title, due_at=now + timedelta(days=due_days),
                status=status, submitted_at=now - timedelta(days=1) if status in ("submitted", "resubmit", "done") else None,
                reviewed_at=now if status == "done" else None)
            db.add(row); db.flush(); created.append(title)
        return row

    def submission(a, name: str, data: bytes, ctype: str, by: str = "student"):
        row = db.query(models_v2.Submission).filter(models_v2.Submission.assignment_id == a.id,
            models_v2.Submission.file_name == name).first()
        if row is None:
            row = models_v2.Submission(assignment_id=a.id, file_name=name, content_type=ctype, size=len(data),
                data=data, submitted_at=now - timedelta(days=1), submitted_by=by)
            db.add(row); db.flush(); created.append(name)
        return row

    homework = assignment("숙제 제출과 오답 수업", "submitted", -1)
    sub = submission(homework, "학생 풀이.pdf", solution, "application/pdf")
    submission(homework, "학생 풀이 사진.png", photo, "image/png")
    proxy = assignment("카톡 대리 제출", "submitted", 0)
    submission(proxy, "선생님 대리 등록.pdf", explanation, "application/pdf", "teacher")
    assignment("제출 전 숙제", "assigned", 3)
    assignment("재제출 요청", "resubmit", -2)
    assignment("확인 완료 숙제", "done", -5)

    for series, name, data in (("FIX", "계산 실수", solution), ("PATCH", "이차함수 개념", explanation)):
        title_like = f"{series} % {name}"
        fp = (db.query(models_plus.FixPatch, models_v2.Assignment)
              .join(models_v2.Assignment, models_v2.Assignment.id == models_plus.FixPatch.assignment_id)
              .filter(models_plus.FixPatch.student_id == student.id,
                      models_v2.Assignment.title.like(title_like)).first())
        if fp is None:
            from ..v2_fixpatch import create_fixpatch
            a = create_fixpatch(db, student_id=student.id, series=series, name=name,
                due_at=now + timedelta(days=1))
            created.append(a.title)
        else:
            a = fp[1]
        submission(a, f"{series} 학생 제출.pdf", data, "application/pdf")
        if a.status == "assigned":
            a.status, a.submitted_at = "submitted", now - timedelta(days=1)

    exam_title = mark + "실전 모의고사"
    exam = db.query(models_mock.MockExam).filter(models_mock.MockExam.title == exam_title,
        models_mock.MockExam.owner_student_id == student.id).first()
    if exam is None:
        exam = models_mock.MockExam(title=exam_title, kind="class", subject="수학", owner_student_id=student.id)
        db.add(exam); db.flush(); created.append(exam_title)
    mock_assignment = assignment("모의고사 풀이·오답노트", "submitted", -1)
    task = db.query(models_mock.MockTask).filter(models_mock.MockTask.assignment_id == mock_assignment.id).first()
    if task is None:
        db.add(models_mock.MockTask(assignment_id=mock_assignment.id, exam_id=exam.id,
            result_modes="files", note_mode="required", note_scope="picked", result_due_at=now,
            note_due_at=now + timedelta(days=1)))
    attempt = db.query(models_mock.MockAttempt).filter(models_mock.MockAttempt.exam_id == exam.id,
        models_mock.MockAttempt.student_id == student.id).first()
    if attempt is None:
        attempt = models_mock.MockAttempt(exam_id=exam.id, student_id=student.id,
            assignment_id=mock_assignment.id, status="submitted", result_submitted_at=now - timedelta(days=1),
            note_submitted_at=now - timedelta(days=1))
        db.add(attempt); db.flush(); created.append("mock attempt")
    for purpose, name, data, ctype, owner, by in (
        ("paper", "모의고사 시험지.pdf", paper, "application/pdf", "exam", "student"),
        ("solution", "모의고사 해설지.pdf", explanation, "application/pdf", "exam", "student"),
        ("result", "학생 모의고사 풀이.png", photo, "image/png", "attempt", "student"),
        ("note", "선생님 대리 오답노트.pdf", solution, "application/pdf", "attempt", "teacher"),
    ):
        condition = [models_mock.MockFile.file_name == name]
        condition.append(models_mock.MockFile.exam_id == exam.id if owner == "exam" else models_mock.MockFile.attempt_id == attempt.id)
        if db.query(models_mock.MockFile).filter(*condition).first() is None:
            db.add(models_mock.MockFile(exam_id=exam.id if owner == "exam" else None,
                attempt_id=attempt.id if owner == "attempt" else None, purpose=purpose, file_name=name,
                content_type=ctype, size=len(data), data=data, submitted_at=now - timedelta(days=1),
                submitted_by=by))
            created.append(name)

    lesson_title = mark + "오답 수업"
    lesson = db.query(models_v2.Lesson).filter(models_v2.Lesson.student_id == student.id,
        models_v2.Lesson.title == lesson_title).first()
    if lesson is None:
        lesson = models_v2.Lesson(student_id=student.id, starts_at=now - timedelta(days=1),
            ends_at=now - timedelta(days=1, hours=-2), subject="수학", title=lesson_title)
        db.add(lesson); db.flush(); created.append(lesson_title)
    if db.query(models_v2.LessonFeedback).filter(models_v2.LessonFeedback.lesson_id == lesson.id).first() is None:
        db.add(models_v2.LessonFeedback(lesson_id=lesson.id, understanding=4,
            good="이차방정식의 인수분해를 잘했어요.", fix="계산 부호를 다시 확인해요.",
            next_prep="FIX와 PATCH를 혼자 풀어 보기", is_published=True))
    next_title = mark + "다음 수업"
    if db.query(models_v2.Lesson).filter(models_v2.Lesson.student_id == student.id,
            models_v2.Lesson.title == next_title).first() is None:
        db.add(models_v2.Lesson(student_id=student.id, starts_at=now + timedelta(days=2),
            ends_at=now + timedelta(days=2, hours=2), subject="수학", title=next_title))

    session = db.query(models_class.ClassSession).filter(models_class.ClassSession.lesson_id == lesson.id).first()
    if session is None:
        session = models_class.ClassSession(lesson_id=lesson.id, student_id=student.id, status="wrapped",
            started_at=lesson.starts_at, ended_at=lesson.ends_at)
        db.add(session); db.flush(); created.append("class session")
    sha = hashlib.sha256(solution).hexdigest()
    base = db.query(models_class.ClassFile).filter(models_class.ClassFile.student_id == student.id,
        models_class.ClassFile.sha256 == sha).first()
    if base is None:
        base = models_class.ClassFile(student_id=student.id, origin="pinned", file_name="학생 풀이 원본.pdf",
            content_type="application/pdf", size=len(solution), sha256=sha, data=solution)
        db.add(base); db.flush()
    board = db.query(models_class.ClassBoard).filter(models_class.ClassBoard.student_id == student.id,
        models_class.ClassBoard.source_kind == "submission", models_class.ClassBoard.source_id == sub.id).first()
    if board is None:
        board = models_class.ClassBoard(student_id=student.id, title=mark + "공개 판서", base_file_id=base.id,
            source_kind="submission", source_id=sub.id, layout=json.dumps([{"key":"p1","src":"base","n":1}]),
            created_session_id=session.id, last_session_id=session.id)
        db.add(board); db.flush(); created.append("class board")
    if db.query(models_class.ClassMaterial).filter(models_class.ClassMaterial.session_id == session.id,
            models_class.ClassMaterial.board_id == board.id).first() is None:
        db.add(models_class.ClassMaterial(session_id=session.id, student_id=student.id, source_kind="submission",
            source_id=sub.id, board_id=board.id, title=board.title, position=0, status="unresolved"))
    ink = {"v":1,"items":[
        {"id":"demo-pen-1","t":"pen","c":"#D52B32","w":1.42,"pts":[65,185,0.5,90,178,0.5,115,185,0.5]},
        {"id":"demo-sticker-1","t":"sticker","c":"#2448C5","size":32,"at":[65,220],
         "text":"조건 확인","motif":"glass","rot":-0.08},
        {"id":"demo-sticker-2","t":"sticker","c":"#D52B32","size":30,"at":[70,320],
         "text":"계산 실수","motif":"calc","rot":0.04},
    ]}
    if db.query(models_class.ClassBoardPage).filter(models_class.ClassBoardPage.board_id == board.id,
            models_class.ClassBoardPage.page_key == "p1").first() is None:
        db.add(models_class.ClassBoardPage(board_id=board.id, page_key="p1", ink=json.dumps(ink, ensure_ascii=False),
            session_id=session.id))
    if db.query(models_class.ClassBoardVersion).filter(models_class.ClassBoardVersion.board_id == board.id,
            models_class.ClassBoardVersion.version_no == 1).first() is None:
        db.add(models_class.ClassBoardVersion(board_id=board.id, student_id=student.id, session_id=session.id,
            lesson_id=lesson.id, version_no=1, title=board.title, base_file_id=base.id,
            snapshot=json.dumps({"layout":[{"key":"p1","src":"base","n":1}],"pages":{"p1":ink}}, ensure_ascii=False),
            page_count=1, published_at=now - timedelta(days=1)))
    if db.query(models_class.ClassUnresolved).filter(models_class.ClassUnresolved.board_id == board.id,
            models_class.ClassUnresolved.question_no == "2").first() is None:
        db.add(models_class.ClassUnresolved(student_id=student.id, board_id=board.id, page_key="p1",
            question_no="2", memo="부호를 확인한 뒤 다시 풀기", opened_session_id=session.id))


    db.flush()
    print(f"CLASS 데모 학생 {student.id}: {len(created)}개 추가")
