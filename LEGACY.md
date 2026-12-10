# LEGACY.md — 기존 AIMON 기능 재사용 계획

기준: `i-loveyou-too/mathcheck` 브랜치 `aimon2-integrate` (커밋 `12fc8fd`, 2026-12-10 분석).
원칙: **읽기·추출만.** 운영 중인 AIMON 1.0/2.x와 그 DB는 변경하지 않는다. 코드를 가져올 때는 STUDIO 모듈 구조(도구·블록·records·workspace_id)에 맞게 다시 감싼다. 1.0(스프린트·단어·수특 챌린지)은 옮기지 않는다.

## 기존 구조 요약

- 백엔드: FastAPI + SQLAlchemy + PostgreSQL(psycopg2), 약 58k줄. 2.x 기능은 `backend/v2*.py`, 모델은 `models_v2.py`, `models_class.py`, `models_mock.py`, `models_plus.py`, `models_calendar.py`, `models_students.py`.
- 프런트: Next.js 16 / React 19 / Tailwind, 2.x 화면은 `frontend/app/v2/*`, CLASS는 `frontend/components/class/*`, `frontend/lib/class/*`.
- 인증: 관리자 HMAC 서명 쿠키(`admin_auth.py`), 학생 인증(`student_auth.py`). 테넌트 개념 없음(단일 학원).
- 파일: DB/로컬 디스크 저장(분리 필요).
- AI: Gemini(`ai_gemini.py`, `v2_ai.py`), 실행 기록 `AiRun`(models_plus).

## 재사용 대상 → STUDIO 모듈

| 기존 코드 | 검증된 기능 | STUDIO 목적지 | 재사용 방식 | 단계 |
|---|---|---|---|---|
| `v2_assist.py`, `assist_parse.py` | 자연어 → 계획 → 승인 → 실행 → 되돌리기, 파서 우선 | AGENT | 흐름은 `tools/runtime.py`에 일반화 완료(1단계). 학생 이름 인식 `find_students`, 의도 정규식, 날짜 표현 파싱을 `agent/parse.py`로 이식 | 4 |
| `assign_parse.py`, `v2_assignment_import.py` | 과제 문장 파싱(교재·쪽수·번호) | EDUCATION(assignment) | 파서 함수 이식 + 도구 `assignment.import_preview` | 5 |
| `v2_calendar.py`, `models_calendar.py`, `models_v2.Lesson` | 수업 일정, 변경 이력 | BASIC(calendar) | 데이터 모델 개념 참고, records 기반으로 새로 | 3 |
| `v2_students.py`, `models_students.py` | 학생 프로필·상태(재원/퇴원) 로그 | BASIC(students) | 필드·상태 전이 규칙 재사용 | 3 |
| `v2_mock.py` (`grade_for`, `grade_attempt`, `gradable`, `norm_answer`) | 자동 채점, 등급컷, 정답 확인 상태, 낙관적 잠금 | EDUCATION(grade) | 순수 함수 그대로 이식 + 테스트 이식 | 5 |
| `models_mock.py`, `mock_parse.py`, `v2_mock_import.py` | 시험·문항 메타(번호·배점·영역·단원·정답) | EDUCATION(bank) | 문항 메타 스키마 재사용, 원본 PDF/이미지 보존 | 5 |
| `v2_fixpatch.py`, `models_plus.FixPatch` | 오답 재출제(FIX/PATCH) | EDUCATION(fix) | 규칙 재사용, 복습 간격 설정화 | 5 |
| `v2_reports.py`, `v2_wrapup.py`, `ParentLink` | 기간 리포트, 수업 마무리, 학부모 링크 | EDUCATION(report) | 리포트 구성(피드백·과제 현황·총평) 재사용, 블록화 | 5 |
| `v2_class.py`, `models_class.py`, `components/class/*`, `lib/class/{ink,sync,store,pdf}.ts` | CLASS 판서, PDF, 획 단위 병합(`base_rev`), 미해결 문제 | EDUCATION(class), SOLVE | 프런트 필기 엔진 이식, 판서 API는 records+파일 저장소로 | 5 |
| `v2_textbooks.py`, `models_textbook.py` | 학생별 주교재 | EDUCATION(assignment) | 교재 목록 스키마 | 5 |
| `v2_dday.py` | D-day | BASIC(calendar) 블록 | 로직 이식 | 3 |
| `v2_ai.py`, `AiRun` | 선생님 메모 정리·제안, 토큰·비용 기록, 캐시 | PERSONAL AI | `AiRun` 개념을 LLM 어댑터 기록으로 | 7 |
| `frontend/app/v2/v2.css` | 그래프 종이, 형광펜, 2.x 폼 스타일 | web 디자인 토큰 | 색·모눈·형광펜 표현 재사용 | 2 |

## 데이터 이전

- 상승수학 데이터 이전은 **별도 승인 사항**. 이전할 때는 운영 DB를 읽기 전용 덤프로만 사용하고, STUDIO에 `상승수학` 워크스페이스를 만들어 넣는다. 운영 DB에는 쓰지 않는다.
- 이전 도구는 `api/scripts/import_aimon2.py`(예정) — 학생·수업·과제·모의고사·리포트 순서.

## 추출 진행 기록

| 날짜 | 항목 | 결과 |
|---|---|---|
| 2026-12-10 | v2_assist 계획·승인·실행·되돌리기 흐름 | `tools/runtime.py`로 일반화(미리보기=SAVEPOINT 롤백, 원자 실행, verify, undo 체인) |
| 2026-12-10 | CLASS `base_rev` 충돌 처리 | `core.spec_patch`의 base_rev 충돌(409)로 적용 |
| 2026-12-10 | v2_mock `norm_answer`·`gradable`·`grade_attempt` | `modules/education.py` `grade_marks`로 이식(원문자 번호, 앞자리 0, 미확인 정답·서술형은 직접 채점 대기, 배점 없으면 점수 미표시) |
| 2026-12-10 | 모의고사 과제·오답 FIX/PATCH 흐름 | `solve`·`fix` 모듈(채점 즉시 1·3·7일 복습 예약, 밀린 복습 → PATCH 학습지) |
| 2026-12-10 | 2.0 리포트(기간 수업 피드백·과제 현황·림쌤 총평·학부모 링크) | `report` 모듈 + `/r/{채널}/{토큰}` |
