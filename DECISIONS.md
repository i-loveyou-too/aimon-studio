# DECISIONS.md — 주요 기술 결정

형식: 번호 · 날짜 · 결정 · 이유 · 대안

### D-001 · 2026-12-10 · 신규 독립 저장소 `aimon-studio`, 모노레포(`api/` + `web/`)
- 이유: 운영 중인 mathcheck와 완전히 분리(배포·DB·장애). 백엔드·프런트가 같은 Spec 스키마를 공유하므로 한 저장소가 편함.
- 대안: mathcheck 안 `/studio` 경로 — 운영 영향 위험으로 기각.

### D-002 · 2026-12-10 · 백엔드 FastAPI + SQLAlchemy 2 + PostgreSQL 16 + Alembic
- 이유: 기존 AIMON과 같은 스택이라 채점·파서·CLASS 코드를 그대로 옮길 수 있음. Postgres RLS·JSONB 필요.
- 드라이버는 psycopg 3 (psycopg2 대신, 최신 유지).

### D-003 · 2026-12-10 · 공유 DB + `workspace_id` + PostgreSQL RLS (FORCE)
- 이유: 확정 설계 결정 6. 앱 코드에서 필터를 빠뜨려도 DB가 막음(fail closed). 채널 수와 무관한 운영비.
- 구현: 트랜잭션 시작 시 `set_config('app.workspace_id', ..., true)`. 앱 DB 역할은 non-superuser.
- 대안: 채널별 DB/스키마 — 운영·마이그레이션 비용으로 기각.

### D-004 · 2026-12-10 · 모든 편집은 RFC 6902 JSON Patch, 버전마다 전체 spec 저장
- 이유: AI·드래그 앤 드롭·워크플로가 같은 형식으로 변경을 냄(확정 설계 결정 2). 전체 스냅샷 저장으로 복원이 단순(spec은 작음).
- 되돌리기는 이전 rev를 새 rev로 복사(히스토리 삭제 없음).

### D-005 · 2026-12-10 · 도구 실행기: 미리보기 = SAVEPOINT에서 실제 실행 후 롤백
- 이유: 미리보기와 실제 실행 결과가 어긋나지 않음(같은 코드 경로). 도구마다 별도 dry-run 로직 불필요.
- 제약: 외부 효과(메시지 발송·결제)가 있는 도구는 `ctx.dry_run`을 확인하고 건너뛰어야 함 + irreversible로 선언.

### D-006 · 2026-12-10 · 승인 정책
- read: 바로 / reversible: UI 클릭은 승인으로 간주, agent·flow·api는 approved 필요 / irreversible: 항상 approved.
- 이유: 확정 설계 "위험도 3단계". 사람이 버튼을 누르는 것 자체가 승인.

### D-007 · 2026-12-10 · 모듈 데이터는 범용 `records`(JSONB) + `record_history`
- 이유: BASIC 모듈(캘린더·체크리스트·메모·타이머)을 테이블 추가 없이 빠르게, 버전·롤백을 한 곳에서. 모듈이 pydantic으로 data 검증.
- 예외: 대량·관계형 조회가 필요한 EDUCATION(문항·채점)은 전용 테이블을 둘 수 있음(그때도 workspace_id + RLS).

### D-008 · 2026-12-10 · 인증: 이메일+비밀번호(scrypt), 불투명 세션 토큰(DB에 SHA-256), Bearer 또는 httpOnly 쿠키
- 이유: 외부 의존 없이 안전. 토큰 폐기(로그아웃) 즉시 반영. 소셜 로그인은 8단계.

### D-009 · 2026-12-10 · 가입 시 개인 공간(personal workspace) 자동 생성
- 이유: Student Studio = 같은 엔진 + 학생 권한(확정 설계 결정 5). 학생 개인 데이터 소유를 처음부터 분리.

### D-010 · 2026-12-10 · 남의 워크스페이스 접근은 403이 아니라 404
- 이유: 채널 존재 여부 노출 방지.
