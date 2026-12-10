# PROGRESS.md — 완료 · 미완료 · 다음 작업

마지막 갱신: 2026-12-10 (5단계 EDUCATION 완료)

## 현재 위치

**1 FOUNDATION ☑ · 2 STUDIO ☑ · 3 BASIC ☑ · 4 AGENT ☑ · 5 EDUCATION ☑ → 6단계 FLOW 착수.** API 테스트 59개 + 브라우저 e2e 3개 통과(TEST.md).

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
- [x] web: 로그인·가입, 내 공간, 워크스페이스(프로젝트·모듈·학생·구성원·실행 기록), 블록 편집기(드래그 앤 드롭·클릭 추가·이동·props 폼·섹션 배치·페이지 추가·테마·이력 복원·토스트 되돌리기·게시), 역할별 화면, 공개 페이지

## 미완료 (단계 순)

- [ ] 6 FLOW · 7 PERSONAL AI · 8 PLATFORM (ROADMAP.md)
- [ ] EDUCATION 남은 것: class(판서, D-014 보류), 문항 PDF 업로드 시 페이지별 분할(지금은 PDF 문항은 학습지에 '원본 파일 참고' 텍스트로만 들어감 → pypdf로 페이지를 학습지에 직접 합치기), 해설 파일 업로드 화면, 문항 태그·난이도 편집 화면
- [ ] web: 모바일 편집기 레이아웃(지금은 데스크톱 3단), 블록 키보드 이동

## 다음 작업 (바로 이어서 할 것)

**6 FLOW** — spec.flows(이미 스키마·검증 있음: Trigger manual/schedule/event, Step tool/input/when/for_each)를 실제로 실행.
1. `studio/flow/engine.py`: 도구 실행 결과의 events(ToolContext.events) → 같은 워크스페이스의 게시/현재 rev spec에서 `enabled` 이고 trigger.event가 맞는 flow 찾기 → `flow_runs` 테이블(RLS)에 기록 → 단계마다 `runtime.execute(via="flow", approved=True)`; irreversible 단계는 승인 대기 큐(status=waiting)에 넣고 강사가 승인.
2. 입력 템플릿: `{{event.subject_id}}`, `{{event.wrong}}`, `{{today}}`, `{{week_start}}` 치환. `when`: `len(event.wrong) >= 3` 수준의 안전한 미니 식(파이썬 eval 금지, 직접 파서). `for_each`: 학생 전체 등.
3. 무한 루프 방지: flow가 일으킨 이벤트로는 같은 flow를 다시 부르지 않음(깊이 제한 3).
4. schedule: `studio/flow/scheduler.py` (cron 파서 직접, 분 단위 tick; `python -m studio.flow.scheduler` 또는 API 백그라운드). 테스트는 tick(now)를 직접 호출.
5. 도구: `flow.run`(manual), `flow.runs`, `flow.approve`, `flow.reject`. 레시피 2종: "매주 일요일 21시 학생별 리포트 만들기", "채점 후 오답 3개 이상이면 PATCH 학습지".
6. web: 편집기 오른쪽 '자동화' 탭(레시피 폼 → spec.flows patch, 켜기/끄기, 실행 기록·승인 대기). 에이전트 규칙 "매주 일요일 밤 9시에 리포트 만들어줘" → flows patch.
7. 테스트: tests/test_flow.py, e2e는 레시피 켜기 → 학생 제출 → 자동 PATCH 확인.

## 알려진 이슈·메모

- 컨테이너에서 PostgreSQL은 `sudo service postgresql start`로 켜야 함.
- `next start` 재시작 시 이전 프로세스가 3000번을 잡고 있으면 새 빌드 청크를 못 찾음 → 이전 next-server 종료 후 실행.
- 운영 배포 설정 없음(승인 전 금지).
- LLM 폴백은 기본 꺼짐. 켜려면 `STUDIO_LLM=anthropic` + `ant auth login`(또는 ANTHROPIC_API_KEY). 키가 없으면 규칙 계획기만 동작.
