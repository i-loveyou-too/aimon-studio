# AGENTS.md — 개발 규칙

새 세션은 이 순서로 읽고 바로 이어서 개발한다: **AGENTS.md → PROGRESS.md → ROADMAP.md → ARCHITECTURE.md**.
나머지(VISION, DECISIONS, LEGACY, TEST)는 필요할 때 읽는다.

## 절대 규칙

1. **기존 AIMON(`i-loveyou-too/mathcheck`) 운영 환경과 데이터는 건드리지 않는다.** `aimon2-integrate` 브랜치는 읽기·참조·코드 추출용이다. 운영 DB 접속, 운영 배포, mathcheck에 push 금지. 운영 배포는 경림의 별도 승인 전까지 금지.
2. **모든 기능은 모듈의 도구(tool)로 만든다.** 화면(UI)·AI 에이전트·워크플로는 같은 도구를 같은 실행기(`studio/tools/runtime.py`)로 호출한다. 화면 전용 API, AI 전용 경로를 따로 만들지 않는다.
3. **AI는 코드를 만들지 않는다.** 에이전트의 출력은 도구 호출 목록과 Spec patch뿐이다. 실행 결과는 도구의 `verify`(사후 조건)로 확인하고, 실패하면 롤백한다.
4. **Spec 하나를 공유한다.** AI 대화·드래그 앤 드롭·워크플로 편집기는 모두 프로젝트의 System Spec(JSON)을 `core.spec_patch`(RFC 6902 JSON Patch)로 고친다. 저장 형식을 편집기마다 따로 두지 않는다.
5. **격리·권한·버전·롤백이 기본값이다.**
   - 테넌트 테이블은 반드시 `workspace_id` 컬럼 + RLS 정책(`tenant_isolation`)을 가진다. 새 테이블을 만들면 마이그레이션에서 RLS를 켜고 `tests/test_isolation.py`에 검사를 추가한다.
   - 도구는 `roles`와 `risk`(read / reversible / irreversible)를 반드시 선언한다. reversible 도구는 `undo` 호출을 돌려준다.
   - 모듈 데이터는 `studio/modules/records.py`로 저장한다(버전·이력 자동). 직접 UPDATE로 이력을 건너뛰지 않는다.
6. **목업·가짜 실행 금지.** 화면에 보이는 버튼은 실제 도구를 호출해야 한다. 데모 데이터는 seed 스크립트로만 넣는다.
7. **저작권:** 평가원·교육청 기출 원본은 권리 확인 전까지 내부용(상승수학 워크스페이스)으로만 다룬다. 공용 문제은행에는 메타데이터만 둔다.

## 작업 루프

구현 → 테스트 작성·실행 → 검증 → 문서 갱신(PROGRESS, TEST, 필요 시 DECISIONS/ARCHITECTURE) → 커밋·push → 다음 작업.
작업을 멈출 때는 반드시 PROGRESS.md의 "다음 작업"을 최신으로 만든다.

## 코드 규칙

- 백엔드: Python 3.12+, FastAPI, SQLAlchemy 2, PostgreSQL 16, Alembic. 위치 `api/`.
- 프런트엔드: Next.js(App Router) + TypeScript. 위치 `web/`.
- 사용자에게 보이는 문구는 한국어, 짧고 구어체(기존 AIMON 2.x 말투: "~해요").
- 도구 이름은 `<module>.<동사_명사>` (예: `calendar.event_create`). 블록은 `<module>.<이름>`, 이벤트는 `<module>.<과거형>`.
- 새 모듈 추가 절차: `studio/modules/<id>.py`에 입력 모델·도구·블록·설정 정의 → `registry.register(Module(...))` → `studio/modules/__init__.py`에 import → 테스트(`tests/test_module_<id>.py`) → ARCHITECTURE.md 모듈 표 갱신.
- 디자인: AI가 만든 티가 나지 않게. 흰 종이·검정 글씨, 채점 펜 빨강(`#d33b2c`) 하나만 강조색. 체크(✓)·동그라미·X·밑줄·형광펜 같은 손글씨 첨삭 표시를 쓴다. 그라데이션·이모지 장식·둥근 카드 남발 금지.

## 로컬 실행

```bash
# DB (최초 1회)
sudo service postgresql start
sudo -u postgres psql -c "CREATE ROLE studio LOGIN PASSWORD 'studio';" \
  -c "CREATE DATABASE studio OWNER studio;" -c "CREATE DATABASE studio_test OWNER studio;"
# 주의: studio 역할은 superuser가 아니어야 RLS가 적용된다.

python3 -m venv .venv && .venv/bin/pip install -r api/requirements.txt
cd api && ../.venv/bin/alembic upgrade head          # 마이그레이션
../.venv/bin/pytest                                   # 테스트 (studio_test DB를 매번 초기화)
../.venv/bin/uvicorn studio.main:app --reload --port 8000

# 웹 (다른 터미널)
cd web && npm install && npm run build && npm start   # :3000, /api/* → :8000 프록시 (STUDIO_API_URL)
# e2e (API·웹 실행 중일 때). playwright는 전역 설치본 사용
NODE_PATH=$(npm root -g) node e2e/studio.e2e.mjs      # 스크린샷: SHOTS=/tmp
```

환경 변수: `STUDIO_DATABASE_URL`(기본 `postgresql+psycopg://studio:studio@localhost:5432/studio`), `STUDIO_ENV`.

## Git

- 기본 브랜치 `main`. 큰 작업은 브랜치 → PR. 커밋 메시지는 무엇을/왜.
- 비밀값(.env, 키) 커밋 금지.
