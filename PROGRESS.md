# PROGRESS.md — 완료 · 미완료 · 다음 작업

마지막 갱신: 2026-12-10 (2단계 STUDIO, 3단계 BASIC 완료)

## 현재 위치

**1 FOUNDATION ☑ · 2 STUDIO ☑ · 3 BASIC ☑ → 4단계 AGENT 착수.** API 테스트 27개 + 브라우저 e2e 1개 통과(TEST.md).

## 완료

- [x] 기존 mathcheck `aimon2-integrate`(12fc8fd) 분석 → LEGACY.md
- [x] 저장소 `i-loveyou-too/aimon-studio`, 문서 8종
- [x] api: 계정·세션, 개인 공간, 채널, 구성원·역할, RLS 격리
- [x] api: Spec 스키마·검증, JSON Patch, 버전·복원·게시·공개 조회, 역할별 보기(`core.spec_view`)
- [x] api: 모듈 레지스트리 + 도구 실행기(미리보기·승인·원자 실행·verify·기록·undo·이벤트 수집)
- [x] api: BASIC 모듈 students/calendar/checklist/memo/timer (`modules/basic.py`, 공통 `modules/kit.py`)
- [x] web: 로그인·가입, 내 공간, 워크스페이스(프로젝트·모듈·학생·구성원·실행 기록), 블록 편집기(드래그 앤 드롭·클릭 추가·이동·props 폼·섹션 배치·페이지 추가·테마·이력 복원·토스트 되돌리기·게시), 역할별 화면, 공개 페이지

## 미완료 (단계 순)

- [ ] 4 AGENT · 5 EDUCATION · 6 FLOW · 7 PERSONAL AI · 8 PLATFORM (ROADMAP.md)
- [ ] web: 모바일 편집기 레이아웃(지금은 데스크톱 3단), 블록 키보드 이동

## 다음 작업 (바로 이어서 할 것)

1. **4 AGENT**: `api/studio/agent/` — `parse.py`(기존 assist_parse의 학생 이름·날짜·의도 규칙 이식), `planner.py`(요청 → `Call[]`, spec 변경은 `core.spec_patch` ops), `llm.py`(모델 비종속 어댑터, 키 없으면 파서만), 라우터 `POST /w/{slug}/agent/plan` → preview 결과 / `POST /w/{slug}/agent/execute` → `runtime.execute(via="agent", approved=True)`. 정답지 세트 `tests/agent_golden.jsonl`.
2. web: 편집기·워크스페이스에 "AI에게 말하기" 입력창(계획 카드 → 승인 → 실행 → 되돌리기).

## 알려진 이슈·메모

- 컨테이너에서 PostgreSQL은 `sudo service postgresql start`로 켜야 함.
- `next start` 재시작 시 이전 프로세스가 3000번을 잡고 있으면 새 빌드 청크를 못 찾음 → 이전 next-server 종료 후 실행.
- 운영 배포 설정 없음(승인 전 금지).
