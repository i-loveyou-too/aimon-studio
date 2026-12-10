# TEST.md — 테스트·검증 기록

## 실행 방법

```bash
cd api && ../.venv/bin/pytest          # studio_test DB를 DROP SCHEMA 후 alembic upgrade head로 매번 새로 만듦
```

## 테스트 목록 (api/tests)

| 파일 | 검증 내용 |
|---|---|
| test_patch.py | RFC 6902 add/remove/replace/move/copy/test, `~0` `~1` 이스케이프, 오류 경로, 입력 불변 |
| test_auth.py | 가입·로그인(대소문자 무시)·me·로그아웃 후 토큰 무효, 중복 가입 409, 틀린 비밀번호 401, 미로그인 401, scrypt 해시 저장 |
| test_isolation.py | 남의 워크스페이스 404, 남의 project_id 404, 테넌트 미설정 0행(RLS fail closed), 다른 테넌트로 raw SQL도 0행, 남의 workspace_id로 INSERT 시 RLS 거부, 역할별 도구 제한(학생·조교·강사 추가 제한) |
| test_module_basic.py | 모듈 미설치 시 도구 거부·의존 순서·사용 중 끄기 거부, 학생 명단·상태 변경·되돌리기·학생/학부모 프라이버시, 일정 역할별 가시성·이동·되돌리기·시간 검증, 체크리스트 학생 체크 가능·추가/삭제 불가·타인 비공개·되돌리기, 메모 비공개/공유, 타이머 시작·중복·종료·요약·설정, spec 블록 검증(audience·props·모듈 선언·미설치), 역할별 spec_view(게시본만) |
| test_agent.py | 정답지 16건(agent_golden.jsonl: 요청 → 기대 도구 순서·입력·미리보기 spec), 계획은 흔적 없음 → 실행(via=agent, note) → 전부 되돌리기, 권한 상속(학생 요청의 학생 추가 403, 본인 일정은 허용), 모호한 이름 질문, 미인식 요청 + 가짜 LLM 폴백(없는 도구 버림, 모듈 꺼짐 검사), 모듈 켜기+사용을 한 계획으로 실행 |
| test_tools.py | 프로젝트 생성→patch→이력→복원, base_rev 충돌 409, 잘못된 spec 6종 거부·저장 안 됨, 되돌리기·되돌리기의 되돌리기, 미리보기 흔적 없음, 배치 원자성+실패 기록, 게시 승인 필수·공개 페이지는 public만·보관 시 비공개, agent/flow 승인 필수·flow 금지 도구, verify 실패 롤백, 레지스트리 manifest, 모듈 설치 오류 |

## 브라우저 e2e (web/e2e/studio.e2e.mjs)

가입 → 채널 생성 → 모듈 3개 켜기 → 학생 추가 → 프로젝트 생성 → 팔레트에서 빈 섹션으로 드래그(rev 2, 실제 학생 데이터 렌더) → 클릭 추가 → 블록 드래그로 순서 변경 → props 폼 저장 → 새로고침 유지 → 토스트 되돌리기 → 이력에서 옛 버전 복원 → 공개 페이지 추가 + D-day → 미리보기 → 게시(확인 대화상자) → 로그아웃 상태 공개 페이지에 D-day만 보임(강사 블록 비공개).

## 브라우저 e2e (web/e2e/agent.e2e.mjs)

"고2 정윤지 학생 추가해줘"(모듈 자동 켜기 포함) → 실행 → 명단에 표시, "윤지 내일 7시 수업 추가" → 실행, 편집기에서 "학생용 페이지 만들어줘" → 계획 카드 → 실행(rev 2, 블록 4개) → 전부 되돌리기(rev 3, 페이지 사라짐).

## 실행 기록

| 날짜 | 범위 | 결과 | 비고 |
|---|---|---|---|
| 2026-12-10 | api 전체 (1단계) | 19 passed | PostgreSQL 16 로컬, 역할 studio(non-superuser) |
| 2026-12-10 | api 전체 (1+3단계) | 27 passed | |
| 2026-12-10 | web e2e (2단계) | E2E OK | next build 통과, Chromium headless |
| 2026-12-10 | api 전체 (1~4단계) | 48 passed | 정답지 16/16 |
| 2026-12-10 | web e2e studio + agent | 둘 다 E2E OK | |
