# UI_PARITY.md — 기존 AIMON 2.x ↔ STUDIO 동등성 기록

기준: `i-loveyou-too/mathcheck` `aimon2-integrate` @ `3f93a52` (AIMON 2.3.1 board-view-only 머지).
방법: 화면·컴포넌트·스타일·백엔드 업무 규칙을 **코드 그대로** 이식했다(D-022). 다시 그린 화면은 없다.
검수: 같은 데모 데이터를 넣은 기존 앱(로컬 DB, 운영 아님)과 STUDIO를 23개 화면 × 390/768/1440px로 나란히 캡처해 비교했다(아래 '캡처 검수').

## 1. 무엇을 그대로 가져왔나

| 기존 위치 (mathcheck/frontend) | STUDIO 위치 (web) | 바꾼 것 |
|---|---|---|
| `app/v2/**` (29개 화면, `v2.css`) | `app/(aimon)/v2/**` | 홈(`page.tsx`)만 섹션 컴포넌트 조합으로 나눔(화면 결과 동일), `embed/` 추가 |
| `app/layout.tsx`, `app/globals.css` (Pretendard·SUIT·KaTeX) | `app/(aimon)/layout.tsx`, `app/(aimon)/globals.css` | 없음 |
| `components/v2/**`, `components/class/**` | 같은 경로 | `components/v2/home-blocks.tsx` 추가(홈 섹션 분리) |
| `lib/v2/**`, `lib/class/**`, `lib/api.ts`, `lib/types.ts`, `lib/storage.ts` | 같은 경로 | 없음 (STUDIO 자체 클라이언트는 `lib/studio-api.ts`·`lib/studio-types.ts`로 이름 변경) |
| `tailwind.config.ts`, `postcss.config.js`, `public/aimon-logo.png`, `scripts/copy-pdf-worker.mjs` | 같은 경로 | Tailwind content를 aimon 파일로 한정 |

| 기존 위치 (mathcheck/backend) | STUDIO 위치 (api) | 바꾼 것 |
|---|---|---|
| `v2.py`, `v2_ai`, `v2_assign`, `v2_assignment_import`, `v2_assist`, `v2_calendar`, `v2_class`, `v2_dday`, `v2_fixpatch`, `v2_mock`, `v2_mock_import`, `v2_reports`, `v2_students`, `v2_textbooks`, `v2_wrapup` | `studio/aimon/legacy/` | import 경로만. 예외 2곳: 과제 숨김 규칙(ORM 이벤트 → 호환 세션 규칙, 같은 조건), 학부모 링크 토큰 앞에 채널 주소 |
| `models_*.py`, 파서(`assign_parse`, `assist_parse`, `mock_parse`, `wrapup_parse`, `textbook_common`), `ai_gemini.py` | 같은 폴더 | import 경로만 |
| `database.py`, `models.py`(Student·Admin), `student_auth.py`, `admin_auth.py` | 같은 폴더 (얇은 대체본) | STUDIO 세션·채널·역할로 대체 |
| `seed_v2.py`, `seed_mock.py`, `seed_class_demo.py`, `demo_assets/` | `legacy/seeds/` + `studio/aimon/demo.py` | 실행부만 STUDIO 방식 |

디자인 토큰·로고·타이포그래피·여백·버튼·입력창·아이콘·내비게이션(학생 하단 탭·선생님 사이드바·빠른 이동 ⌘K·AIMON에게 맡기기 ⌘J)·다이얼로그(ResponsiveDialog)·반응형 레이아웃은 모두 원본 파일이 그대로 쓰인다.

## 2. 기능별 이식 여부

✓ = 같은 코드로 동작 확인 · △ = 동작하지만 차이 있음 · — = 이식 안 함

| 영역 | 기능 | 상태 | 검증 |
|---|---|---|---|
| 학생 홈 | 오늘 낼 과제 문장·제출 버튼, D-DAY(내신/수능, 보기 설정), 주간 캘린더(수업·마감·시험 점), 날짜별 일정, 공부 시간 추가, 진행 중인 과제 | ✓ | 캡처 home, e2e |
| 학생 과제 | 목록·상태 표시(✓·!·□), 파일 제출(PDF·사진, 여러 개), 다시 내기, 제출 이력 | ✓ | 캡처 assignments, e2e 제출 |
| 학생 수업 | 수업 상세(배운 것·고칠 것·다음 준비·과제), 수업 리포트 | ✓ | 캡처 lesson, lesson-report |
| 성장 기록 | 리포트 목록·상세, 수업 자료실(판서, 수업 날짜별, 뷰어만·다운로드 없음) | ✓ | 캡처 reports, library, 테스트 class |
| 모의고사(학생) | 답 입력·자동 채점·오답노트(원인·다시 풀기)·파일 제출·추이 | ✓ | 캡처 mock |
| 내 정보 | D-DAY 보기 방식, 주교재, 로그아웃 | ✓ | 캡처 me |
| 학부모 | 링크로 리포트 보기(로그인 없음), 판서 열람 불가 | ✓ | 테스트 parent_link, class |
| 선생님 홈 | 주간/월/일 캘린더, 수업 등록·이동, 마감·시험 같이 보기, 사이드바 배지(과제·수업 기록·모의고사) | ✓ | 캡처 t-home |
| 학생 관리 | 목록·필터·학년, 추가·수정, 재원/휴원/퇴원, 학생 상세(개요·과제·수업·모의고사·수업 자료·리포트), 전화번호 중복 확인 | ✓ | 캡처 t-students, t-student, t-student-class |
| 과제 업무함 | 진행 중/확인 필요/미제출/완료, 일괄(숨김·취소·삭제·마감 변경·되돌리기), 복제, 확인 완료/다시 내기, 대리 제출, 자연어 입력창 | ✓ | 캡처 t-assignments, 테스트 hidden/undo |
| 수업 기록 | 피드백 작성(이해도·잘한 것·고칠 것·다음 준비), 공개, AI 정리 | ✓(AI는 Gemini 키 필요) | 캡처 t-lessons |
| 모의고사(선생님) | 시험지·정답·배점·등급컷, 가져오기(PDF), 응시 확인·확정·공유, 추이 | ✓ | 캡처 t-mock, t-mock-exams, t-mock-exam, t-mock-attempt |
| FIX/PATCH | 번호 매기기(FIX n / PATCH n), 생성·과제 연결 | ✓ | API fixpatch-next |
| 시험일·D-DAY | 시험일 관리 | ✓ | 캡처 t-exam-dates |
| 교재 자료실 | 교재·범위, 학생 주교재 | ✓ | 캡처 t-textbooks |
| 기간 리포트 | 작성·공개·학부모 링크 | ✓ | 캡처 t-reports, 테스트 |
| CLASS | 수업 시작/재개/일시정지/종료, 자료 서랍, 판서(필압·팜 리젝션·도형 보정·제스처·스티커·텍스트·지우개·되돌리기), 쪽 레일, 자동 저장(로컬 보관 + 다른 탭 병합), 전체 화면, 미해결 문제, 마무리(wrapup)·공개·공개 취소·재공개 | ✓ | 캡처 t-class, t-board, 테스트 class, e2e 마우스 필기 |
| AI(Gemini) | 수업 메모 정리·제안, 과제 비서 | △ | 코드 그대로, `GEMINI_API_KEY`가 있을 때만 동작(기존과 같음) |
| 1.0 진도표 | `/student`, `/admin` | — | 2.x 범위 밖. 링크는 STUDIO 홈으로 보냄 |

## 3. STUDIO와 연결한 방식 (워크스페이스·records·tools 유지)

- 데이터: 2.x 테이블 = records(module `aimon`, kind = 테이블 이름에서 `math_v2_` 뗀 것). 학생 = `students.student`. 파일 바이트 = STUDIO 저장소. → RLS 채널 격리, 레코드 이력·버전 그대로.
- 쓰기: 요청 하나가 tool run `aimon.<엔드포인트>` 하나. STUDIO 실행 기록에 보이고 '되돌리기'가 된다.
- 로그인: STUDIO 채널 화면의 'AIMON 화면' → `/aimon/{채널}`. 학생은 2.x 전화번호 로그인도 그대로(채널을 고른 뒤).
- Builder: `aimon.home_focus / week / tasks / class_boards / student_app / teacher_app` 블록, 기본 템플릿 'AIMON 기본'.
- 2.4~2.6: 같은 방식으로 붙인다 — 새 라우터·모델을 `legacy/`에 복사(import만 바꿈) → `studio/aimon/__init__.py`의 `mount`에 추가 → 화면·컴포넌트를 `app/(aimon)`·`components/v2`에 복사 → 블록이 필요하면 섹션을 컴포넌트로 나눠 `embed`에 등록.

## 4. 차이점

| 차이 | 이유 / 처리 |
|---|---|
| 선생님 로그인 아이디 = STUDIO 이메일 | 계정은 STUDIO 하나. 화면은 같은 로그인 폼 |
| 학생 전화번호 로그인은 채널을 먼저 골라야 함, 계정이 연결된 학생만 | 여러 학원이 한 서버를 쓰므로. 연결 안 된 프로필은 403 안내 |
| 학부모 링크 주소에 채널 주소가 붙음 (`/v2/parent/{채널}.{토큰}`) | 로그인 없이 채널을 찾기 위해 |
| STUDIO 자체 `class` 모듈과 2.x CLASS가 따로 있음 | 2.x CLASS가 기준. STUDIO class는 신규 기능 유지(축소 금지). 데이터 합치기는 다음 작업 |
| 같은 마감 시각 과제의 순서 | 기존은 DB 임의 순서, STUDIO는 생성 순 — 동점일 때만 |
| 1.0 진도표 링크 | STUDIO 홈으로 |

## 5. 캡처 검수

2026-12-12 · 기존 앱(:3100, 로컬 `mathcheck_local`) vs STUDIO(:3000). 같은 2.x 시드(seed_v2·seed_mock·seed_class_demo)를 양쪽에 넣음. 차이 % = 같은 위치에서 색이 다른 픽셀 비율(전체 페이지). 양쪽 모두 `/v2` API 4xx·5xx **0건**(69쌍).

| 화면 | 경로 | 390 | 768 | 1440 |
|---|---|---|---|---|
| home | `/v2` | 0.01% | 0.01% | 0.0% |
| assignments | `/v2/assignments` | 0.0% | 0.0% | 0.0% |
| me | `/v2/me` | 0.0% | 0.0% | 0.0% |
| reports | `/v2/reports` | 0.0% | 0.0% | 0.0% |
| library | `/v2/library` | 0.0% | 0.0% | 0.0% |
| lesson | `/v2/lesson/{id}` | 0.0% | 0.0% | 0.0% |
| lesson-report | `/v2/lesson-reports/{id}` | 0.0% | 0.0% | 0.0% |
| mock | `/v2/mock/{id}` | 0.0% | 0.0% | 0.0% |
| t-home | `/v2/teacher` | 0.13% | 4.81% | 0.55% |
| t-students | `/v2/teacher/students` | 1.69% | 0.67% | 0.55% |
| t-student | `/v2/teacher/students/{id}` | 0.0% | 5.14% | 0.15% |
| t-assignments | `/v2/teacher/assignments` | 0.22% | 6.18% | 2.23% |
| t-lessons | `/v2/teacher/lessons` | 0.0% | 6.66% | 0.27% |
| t-reports | `/v2/teacher/reports` | 0.0% | 2.67% | 0.25% |
| t-exam-dates | `/v2/teacher/exam-dates` | 0.0% | 5.1% | 0.25% |
| t-mock | `/v2/teacher/mock` | 0.0% | 3.97% | 0.28% |
| t-mock-exams | `/v2/teacher/mock/exams` | 0.0% | 4.05% | 0.25% |
| t-mock-exam | `/v2/teacher/mock/exams/{id}` | 0.06% | 7.15% | 0.06% |
| t-mock-attempt | `/v2/teacher/mock/{id}` | 0.02% | 5.92% | 0.07% |
| t-textbooks | `/v2/teacher/textbooks` | 0.0% | 2.45% | 0.25% |
| t-board | `/v2/teacher/boards/{id}` | 0.0% | 0.0% | 0.0% |
| t-class | `/v2/class/{id}` | 0.0% | 0.0% | 0.0% |
| t-student-class | `/v2/teacher/students/{CLASS 데모}` | 0.03% | 5.46% | 0.15% |

해석:
- 학생 화면 8종: 0~0.01% (홈의 0.01%는 글자 몇 픽셀, 두 시드를 넣은 시각 차이).
- 선생님 화면의 차이는 **데이터 차이**뿐: 기존 로컬 DB에는 테스트 학생 3명(teststudent1·2, 예림)이 더 있어 사이드바 '학생 바로 가기'가 3줄(114px) 길다 → 768px에서 높이·위치가 밀려 2~7%, 1440px에서 0.06~0.55%. 학생별 색 점은 학생 id로 정해져 다르게 보임. 과제 업무함 768px는 같은 마감 시각 과제 두 개의 순서가 다름(동점 정렬, 4장 참고).
- 레이아웃·컴포넌트·글꼴·색·간격의 차이는 없음(나란히 이미지 확인).
- 글꼴 CDN(jsdelivr)은 이 컨테이너에서 막혀 있어 양쪽 모두 대체 글꼴로 찍힘(같은 조건).

추가 검증: `api/tests/test_aimon_compat.py` 7개(로그인·역할·쓰기=실행 기록·되돌리기·숨김 규칙·학부모 링크·채널 격리·CLASS 판서 저장/병합/공개), `web/e2e/aimon.e2e.mjs`(학생 전화번호 로그인→제출, 선생님 STUDIO 로그인→AIMON 화면→CLASS 마우스 필기→자동 저장→새로고침 후 유지→공개→학생 수업 자료실, Builder 블록) 통과.
나란히 이미지: 프로젝트 파일 `aimon-studio/parity/` (69장), 다시 찍기: `web/e2e/parity/capture.mjs` + `compare.py`.

## 6. 다시 하는 법

```bash
# 기존 앱(참조, 로컬 DB만): mathcheck aimon2-integrate, DATABASE_URL=...mathcheck_local, uvicorn :8100, next :3100
cd api && ../.venv/bin/python -m studio.aimon.demo     # STUDIO 데모 채널 aimon-demo
# STUDIO: uvicorn :8000, next :3000 (README/AGENTS 로컬 실행)
NODE_PATH=$(npm root -g) node web/e2e/aimon.e2e.mjs
```
