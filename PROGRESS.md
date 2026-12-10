# PROGRESS.md — 완료 · 미완료 · 다음 작업

마지막 갱신: 2026-12-10 (6단계 FLOW 완료)

## 현재 위치

**1 FOUNDATION ☑ · 2 STUDIO ☑ · 3 BASIC ☑ · 4 AGENT ☑ · 5 EDUCATION ☑ · 6 FLOW ☑ → 7단계 PERSONAL AI 착수.** API 테스트 75개 + 브라우저 e2e 4개 통과(TEST.md).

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
- [x] web: 로그인·가입, 내 공간, 워크스페이스(프로젝트·모듈·학생·구성원·실행 기록), 블록 편집기(드래그 앤 드롭·클릭 추가·이동·props 폼·섹션 배치·페이지 추가·테마·이력 복원·토스트 되돌리기·게시), 역할별 화면, 공개 페이지

## 미완료 (단계 순)

- [ ] 7 PERSONAL AI · 8 PLATFORM (ROADMAP.md)
- [ ] FLOW 남은 것: 노드 캔버스에서 단계 직접 끌어 편집(지금은 레시피·AI로 만들고 노드는 보기·켜기·삭제), 스케줄러 운영 실행 방법(지금은 `python -m studio.flow.scheduler` 수동)
- [ ] EDUCATION 남은 것: class(판서, D-014 보류), 문항 PDF 업로드 시 페이지별 분할(지금은 PDF 문항은 학습지에 '원본 파일 참고' 텍스트로만 들어감 → pypdf로 페이지를 학습지에 직접 합치기), 해설 파일 업로드 화면, 문항 태그·난이도 편집 화면
- [ ] web: 모바일 편집기 레이아웃(지금은 데스크톱 3단), 블록 키보드 이동

## 다음 작업 (바로 이어서 할 것)

**7 PERSONAL AI** — 강사 비서·학생 코치. 같은 런타임(도구·권한·미리보기·되돌리기) + 다른 역할·지침.
1. 기억 3종: 설정(spec, 이미 있음), 사실(도구 조회로 그때그때), 맥락 메모 = 새 모듈 `coach`의 records(kind=note: 내용·대상 학생·작성자·만료일). 도구 `coach.note_add/list/forget`.
2. 학생 코치(학생 역할로 호출): "오늘 뭐 해야 해?" → 오늘 체크리스트·복습(fix.due)·과제(solve.list)·일정을 모아 우선순위 계획 카드(규칙 기반, LLM 있으면 문장만 다듬기). "공부 시작" → timer.start, "복습 풀래" → fix.today 블록으로 안내. 학생 권한 밖 도구는 제안만.
3. 강사 비서: "오늘 챙길 것" → 마감 지난 과제·채점 대기(solve submitted)·오답 누적·리포트 미작성 학생·결석(수업 일정 vs 체크) 요약 + 버튼(각각 실제 도구 호출 계획).
4. 능동 제안 카드: FLOW 엔진이 상황 감지(예: 같은 학생 오답 누적 ≥ N, 3일 연속 미제출) → `coach.suggest`(records kind=suggestion, status open/accepted/dismissed) → 화면 카드에서 승인 시 계획 실행. 같은 종류 제안을 3회 승인하면 "자동화로 만들까요?"(레시피 flow 추가 계획) 제안.
5. web: 워크스페이스 첫 화면 '오늘' 카드(강사/학생 각각), 블록 `coach.today`, `coach.suggestions`. 테스트 tests/test_coach.py + e2e.

## 알려진 이슈·메모

- 컨테이너에서 PostgreSQL은 `sudo service postgresql start`로 켜야 함.
- `next start` 재시작 시 이전 프로세스가 3000번을 잡고 있으면 새 빌드 청크를 못 찾음 → 이전 next-server 종료 후 실행.
- 운영 배포 설정 없음(승인 전 금지).
- 예약 자동화는 스케줄러 프로세스가 떠 있어야 실행됨: `cd api && ../.venv/bin/python -m studio.flow.scheduler`.
- LLM 폴백은 기본 꺼짐. 켜려면 `STUDIO_LLM=anthropic` + `ant auth login`(또는 ANTHROPIC_API_KEY). 키가 없으면 규칙 계획기만 동작.
