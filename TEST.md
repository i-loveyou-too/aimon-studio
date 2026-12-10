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
| test_tools.py | 프로젝트 생성→patch→이력→복원, base_rev 충돌 409, 잘못된 spec 6종 거부·저장 안 됨, 되돌리기·되돌리기의 되돌리기, 미리보기 흔적 없음, 배치 원자성+실패 기록, 게시 승인 필수·공개 페이지는 public만·보관 시 비공개, agent/flow 승인 필수·flow 금지 도구, verify 실패 롤백, 레지스트리 manifest, 모듈 설치 오류 |

## 실행 기록

| 날짜 | 범위 | 결과 | 비고 |
|---|---|---|---|
| 2026-12-10 | api 전체 (1단계) | 19 passed | PostgreSQL 16 로컬, 역할 studio(non-superuser) |
