# PROGRESS.md — 완료 · 미완료 · 다음 작업

마지막 갱신: 2026-12-12 (UI/UX PARITY: 기존 AIMON 2.x 화면 이식, 브랜치 claude/ui-parity)

## 현재 위치

**1 FOUNDATION ☑ · 2 STUDIO ☑ · 3 BASIC ☑ · 4 AGENT ☑ · 5 EDUCATION ☑ · 6 FLOW ☑ · 7 PERSONAL AI ☑ · 8 PLATFORM ◐(코드 1차 완료).** API 테스트 91개 + 브라우저 e2e 8개 통과(TEST.md). 운영 배포는 경림 승인 전 금지.

## 완료

- [x] 기존 mathcheck `aimon2-integrate`(12fc8fd) 분석 → LEGACY.md
- [x] 저장소 `i-loveyou-too/aimon-studio`, 문서 8종
- [x] api: 계정·세션, 개인 공간, 채널, 구성원·역할, RLS 격리
- [x] api: Spec 스키마·검증, JSON Patch, 버전·복원·게시·공개 조회, 역할별 보기(`core.spec_view`)
- [x] api: 모듈 레지스트리 + 도구 실행기(미리보기·승인·원자 실행·verify·기록·undo·이벤트 수집)
- [x] api: BASIC 모듈 students/calendar/checklist/memo/timer (`modules/basic.py`, 공통 `modules/kit.py`)
- [x] AGENT: 규칙 계획기(학생·일정·체크리스트·메모·타이머·테마·제목·페이지·블록) + LLM 폴백 어댑터 + plan/execute/전부 되돌리기 API + "말하기" 입력창, 정답지 16건
- [x] EDUCATION: 파일 저장소(files + RLS), bank/paper/grade/solve/fix/report 모듈(`modules/education.py`), 학습지 PDF(reportlab), AIMON 2.x 채점 규칙 이식, FIX 1·3·7일 + PATCH 학습지, 리포트 + 학부모 링크(`/r/{채널}/{토큰}`), 교육 블록 5종, 에이전트 교육 규칙
- [x] web(교육): `/w/{slug}/edu`(문제은행 업로드·정답 입력·학습지·내주기·채점 목록·오답 복습·리포트), `/w/{slug}/solve/{id}`(학생 풀이·빨간펜 ○/✗, 강사 직접 채점), `/w/{slug}/report/{id}`(총평·공유), `/r/{ws}/{token}`
- [x] FLOW: `flow/`(engine·expr·cron·recipes·scheduler), flow_runs(RLS), `flow` 모듈(run/runs/approve/reject/recipes/recipe_build), 편집기 '자동화' 탭(레시피 폼·노드 보기·켜기/끄기·지금 실행·실행 기록·승인/거절), 에이전트 자동화 문장 5종
- [x] PERSONAL AI: `coach` 모듈(기억 메모·오늘·제안 카드·승인/되돌리기·자동화 승격), 모듈 리스너, 워크스페이스 첫 화면 '오늘'/'AI 제안' 카드, 에이전트 문장
- [x] PLATFORM: templates(RLS 읽기 공개/쓰기 소유), 기본 템플릿 2종, 템플릿 저장(데이터 제거)·공개·시작(한 번에 되돌리기), 사용량·플랜(workspaces.plan), 채널 첫 화면 `/c/{채널}`, web 템플릿 고르기·저장 대화상자·사용량 막대
- [x] 다듬기: 학습지 PDF에 PDF 문항 원본을 벡터 그대로 합치기(pypdf), 자동화 노드 직접 편집(빈 자동화·단계 추가=도구 input_schema 폼·↑↓·빼기·조건·시작 조건), 실행 기록에 한글 도구 제목, 메시지 조사 자동(`studio/josa.py`: 을/를·이/가·으로/로), 문제은행 표에서 난이도(★1~5)·태그·해설 파일 올리기/바꾸기/떼기(crud `on_update`로 파일 확인, 학생은 채점 뒤에만 해설), 예약 자동화를 API 안에서도(`STUDIO_SCHEDULER=1`, 백그라운드 스레드), 휴대폰 편집기(900px 이하 탭 3개: 페이지·블록/화면/설정, 블록 누르면 설정으로), 폼 항목·선택지 한글 이름(SchemaForm)
- [x] CLASS(D-021): `class` 모듈(수업·쪽별 판서·판서본 PDF·학생 공개, 학부모 제외), `/w/{slug}/class`(새 수업: 자료 PDF·사진 + 학생, 날짜별 목록 / 학생은 수업 자료실), `/w/{slug}/class/{id}` 판서 보드(pdf.js, 검정·빨강·파랑 펜·형광펜·획 지우개·되돌리기·0.8초 자동 저장·확대·쪽 이동·전체화면·펜 쓰는 중 손바닥 무시), 학생 첫 화면 '수업 자료실' 블록, 기본 템플릿에 class 포함, 에이전트 '판서 켜줘'
- [x] UI/UX PARITY(D-022, UI_PARITY.md): 기존 AIMON 2.x 프런트(`app/(aimon)/v2` 29개 화면, `components/v2`, `components/class`, `lib/v2`, `lib/class`, v2.css·Tailwind 토큰·로고·폰트)를 코드 그대로 이식, 2.x 백엔드 라우터 15개를 records 위 호환 세션(`studio/aimon/orm.py`)으로 실행, 로그인 호환(`studio/aimon/auth_compat.py`), STUDIO 채널 화면 'AIMON 화면' 열기(`/aimon/{채널}`), 데모 채널 시드(`python -m studio.aimon.demo`), 홈 블록 분리 + Builder 블록 `aimon.*` 6종 + 기본 템플릿 'AIMON 기본', 390/768/1440 나란히 캡처 검수
- [x] web: 로그인·가입, 내 공간, 워크스페이스(프로젝트·모듈·학생·구성원·실행 기록), 블록 편집기(드래그 앤 드롭·클릭 추가·이동·props 폼·섹션 배치·페이지 추가·테마·이력 복원·토스트 되돌리기·게시), 역할별 화면, 공개 페이지

## 미완료 (단계 순)

- [ ] PLATFORM 남은 것: 결제·플랜 변경, 커스텀 도메인, 소셜 로그인, S3 저장소, 운영 배포 — 모두 경림 승인 필요
- [ ] PERSONAL AI 남은 것: LLM으로 '오늘' 문장 다듬기(선택), 학생 개인 공간(personal workspace)에서 스스로 계획 세우기 화면
- [ ] FLOW 남은 것: 노드를 캔버스에서 끌어 배치(지금은 목록형 노드 편집: 추가·순서·조건·시작 조건)
- [ ] EDUCATION 남은 것: 여러 쪽 PDF를 올릴 때 쪽마다 문항으로 자동 분할
- [ ] web: 블록 키보드 이동

## 다음 작업 (바로 이어서 할 것)

UI/UX PARITY PR(claude/ui-parity) 검토·머지 후:
0. UI_PARITY.md '남은 차이' 항목: STUDIO class 모듈과 2.x CLASS 데이터 합치기, 2.x 화면 블록을 더 잘게(선생님 화면 섹션), 2.4~2.6 기능은 같은 방식(legacy 라우터 + 컴포넌트 복사)으로 이식.

8단계 + 다듬기 + CLASS까지 완료. 남은 것:
1. CLASS 더하기(필요하면): 미해결 문제 표시, 여러 기기 실시간 동기화(지금은 쪽 단위 저장·충돌 시 다시 불러옴), 펜 압력.
2. 운영 준비(승인 후): S3 저장소, 배포 설정, 결제.

## 알려진 이슈·메모

- 기존 AIMON 화면 확인: `cd api && ../.venv/bin/python -m studio.aimon.demo` → `/aimon/aimon-demo`(학생 010-1111-2222, 선생님 teacher@aimon.demo / password123).
- 컨테이너에서 PostgreSQL은 `sudo service postgresql start`로 켜야 함.
- `next start` 재시작 시 이전 프로세스가 3000번을 잡고 있으면 새 빌드 청크를 못 찾음 → 이전 next-server 종료 후 실행.
- 운영 배포 설정 없음(승인 전 금지).
- 예약 자동화는 스케줄러 프로세스가 떠 있어야 실행됨: `cd api && ../.venv/bin/python -m studio.flow.scheduler`.
- LLM 폴백은 기본 꺼짐. 켜려면 `STUDIO_LLM=anthropic` + `ant auth login`(또는 ANTHROPIC_API_KEY). 키가 없으면 규칙 계획기만 동작.
