# PROGRESS.md — 완료 · 미완료 · 다음 작업

마지막 갱신: 2026-12-10 (1단계 FOUNDATION 완료)

## 현재 위치

**1단계 FOUNDATION 완료 → 2단계 STUDIO 착수 전.** 테스트 19개 통과(TEST.md).

## 완료

- [x] 기존 mathcheck `aimon2-integrate`(12fc8fd) 분석 → LEGACY.md
- [x] 저장소 `i-loveyou-too/aimon-studio` 생성·연결, 문서 8종 작성
- [x] api: 계정·세션 인증, 개인 공간 자동 생성, 채널 워크스페이스, 구성원·역할
- [x] api: Alembic 0001 + RLS(FORCE) 격리
- [x] api: System Spec 스키마·검증, JSON Patch, 버전·복원·게시·공개 조회
- [x] api: 모듈 레지스트리 + `core` 모듈(22개 도구) + `/registry` manifest
- [x] api: 도구 실행기(미리보기·승인·원자 실행·verify·기록·undo) + `/w/{slug}/tools|batch|runs`

## 미완료 (단계 순)

- [ ] 2 STUDIO: `web/` Next.js 편집기·미리보기·게시
- [ ] 3 BASIC: students, calendar, checklist, memo, timer 모듈
- [ ] 4 AGENT · 5 EDUCATION · 6 FLOW · 7 PERSONAL AI · 8 PLATFORM (ROADMAP.md)

## 다음 작업 (바로 이어서 할 것)

1. 편집기에 넣을 블록이 있어야 하므로 **3단계 BASIC 모듈 중 students·calendar·checklist·memo·timer의 도구+블록을 먼저 백엔드에 추가**(블록 렌더 데이터 도구 포함) — STUDIO 팔레트가 실제 블록으로 동작하도록.
2. `web/` Next.js 생성: 로그인/가입 → 워크스페이스 → 프로젝트 → 편집기(팔레트·캔버스·props 폼·미리보기·이력·게시).
3. Playwright e2e(드래그 앤 드롭 → rev 저장 → 미리보기 → 게시 → 공개 페이지).

## 알려진 이슈·메모

- 컨테이너 환경에서 PostgreSQL은 `sudo service postgresql start`로 켜야 함(AGENTS.md 로컬 실행).
- 운영 배포 설정은 아직 없음(승인 전 금지).
