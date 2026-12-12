# ARCHITECTURE.md — 기술·DB·모듈·에이전트 설계

## 전체 구조

```
aimon-studio/
├─ api/                  FastAPI + SQLAlchemy 2 + PostgreSQL (RLS)
│  ├─ studio/
│  │  ├─ main.py         앱 조립 (라우터 등록, 모듈 import = 레지스트리 등록)
│  │  ├─ config.py db.py 설정, 엔진, 테넌트 컨텍스트(set_config 'app.workspace_id')
│  │  ├─ models.py       ORM (아래 DB 표)
│  │  ├─ security.py auth.py   scrypt 비밀번호, 불투명 세션 토큰(SHA-256만 저장), 워크스페이스 컨텍스트
│  │  ├─ spec/           schema.py(Spec 모델) · patch.py(RFC 6902) · validate.py(레지스트리 규칙)
│  │  ├─ modules/        registry.py(Module/Tool/BlockDef) · records.py(버전 저장소) · core.py · <모듈>.py
│  │  ├─ tools/runtime.py  권한→입력검증→미리보기/실행→사후검증→기록→되돌리기
│  │  └─ routers/        auth, workspaces, tools(/w/{slug}/tools/*), registry, public
│  ├─ migrations/        Alembic (0001: 테이블 + RLS 정책)
│  └─ tests/             pytest (studio_test DB, 매 실행 초기화)
└─ web/                  Next.js (2단계부터)
```

## 핵심 개념

### 1. System Spec (하나의 JSON)

프로젝트(= 하나의 교육 시스템)의 모든 설정. 스키마는 `api/studio/spec/schema.py`.

```json
{
  "version": 1,
  "meta":   {"title": "상승수학", "description": ""},
  "theme":  {"accent": "#d33b2c", "paper": "plain|grid|lined", "font": "sans|serif|hand"},
  "modules": {"calendar": {"settings": {}}},
  "pages":  [{"id": "home", "title": "홈", "path": "/", "audience": "teacher|student|parent|public",
              "sections": [{"id": "main", "layout": "one|two|grid",
                            "blocks": [{"id": "b1", "type": "calendar.month", "props": {}}]}]}],
  "flows":  [{"id": "f1", "name": "주간 리포트", "enabled": false,
              "trigger": {"kind": "manual|schedule|event", "cron": "0 21 * * 0", "event": "grade.graded"},
              "steps": [{"id": "s1", "tool": "report.weekly_send", "input": {}}]}]
}
```

검증 2단계: ① pydantic 구조(추가 필드 금지, id/path 형식, 중복 id 금지) ② 레지스트리 규칙(블록 존재·모듈 사용 선언·워크스페이스 설치 여부·블록 audience·props 스키마·flow 도구 존재·flow 허용 도구·이벤트 존재).

### 2. 모든 편집 = Spec patch

- `core.spec_patch {project_id, base_rev, ops[], message}` → 적용 → 검증 → 새 `spec_versions` 행(rev+1).
- `base_rev ≠ current_rev`면 409 conflict (CLASS의 `base_rev` 방식). 편집기는 다시 불러와 재시도.
- 되돌리기 = `core.spec_restore {rev}` (이전 버전을 **새 버전으로** 복사, 이력 보존).
- 게시 = `projects.published_rev` 설정 (`core.spec_publish`, irreversible → 명시 승인 필요). 공개 조회 `GET /public/{ws}/{project}` 는 `audience=public` 페이지만, flows는 제외.

### 3. 모듈 레지스트리

모듈 = `Module(id, version, title, depends_on, settings, tools[], blocks[], events[], core)`.
- **Tool**: `name, title, description, input(pydantic), risk, roles, run(ctx, input) -> ToolResult(output, summary, undo), verify?, flow`.
- **BlockDef**: `name, title, audiences, props(pydantic), data_tool` — 화면 블록. 렌더러는 `data_tool`(read 도구)로 데이터를 가져온다.
- `GET /registry` 가 모든 모듈 manifest(도구 JSON Schema 포함)를 준다. 프런트 편집기와 에이전트가 같은 manifest를 읽는다.

### 4. 도구 실행기 (`tools/runtime.py`)

| 단계 | 내용 |
|---|---|
| 권한 | `ctx.role ∈ tool.roles`, flow에서 `tool.flow` 확인 |
| 입력 | pydantic 검증, 실패 422 |
| 승인 | read: 불필요 / reversible: UI·system은 클릭이 승인, agent·flow·api는 `approved` 필요 / irreversible: 항상 `approved` |
| 미리보기 | SAVEPOINT 안에서 실제 실행 → 결과 반환 → 롤백 (`ctx.dry_run=True`, 외부 발송 도구는 이 플래그를 보고 건너뜀) |
| 실행 | 여러 호출을 하나의 SAVEPOINT로 원자 실행, 각 도구 `verify` 실패 시 전체 롤백(500 verify_failed) |
| 기록 | 쓰기 도구마다 `tool_runs`(actor, via, input, output, undo, status). 실패도 기록 |
| 되돌리기 | `POST /w/{slug}/runs/{id}/undo` → 저장된 undo 호출 실행(그 자체도 기록되어 다시 되돌릴 수 있음) |

API: `POST /w/{slug}/tools/{name} {input, approved, preview}`, `POST /w/{slug}/batch {calls[], approved, preview}`, `GET /w/{slug}/runs`.

### 5. 데이터 격리

- 공유 DB, 테넌트 테이블마다 `workspace_id` + PostgreSQL RLS(`ENABLE` + `FORCE`).
- 정책: `workspace_id = current_setting('app.workspace_id')::uuid`. 세션 트랜잭션 시작 시 `after_begin` 이벤트가 `set_config(..., true)`로 설정 → **설정이 없으면 0행(fail closed)**.
- `memberships`: 자기 행(`app.account_id`) 또는 현재 워크스페이스 행만 보임.
- 비테넌트(전역) 테이블: `accounts`, `auth_sessions`, `workspaces`, `alembic_version`.
- 앱 DB 역할은 superuser가 아니어야 한다(superuser는 RLS 우회).
- API에서도 남의 워크스페이스는 404(존재 자체를 숨김).

### 6. 계정·워크스페이스·역할

- 가입하면 개인 공간(`kind=personal`, 학생 Studio의 바탕)이 자동 생성된다. 강사는 `POST /workspaces`로 채널(`kind=channel`)을 만든다.
- 역할: `owner | teacher | assistant | student | parent`. 강사 추가·제거는 owner만.
- 에이전트 권한 = 부른 사람의 역할(별도 권한 없음).

## DB 테이블 (0001_foundation)

| 테이블 | 테넌트 | 설명 |
|---|---|---|
| accounts | 전역 | 이메일, 이름, scrypt 해시 |
| auth_sessions | 전역 | 토큰 SHA-256, 만료, 폐기 |
| workspaces | 전역 | slug(채널 주소), kind(channel/personal), owner |
| memberships | RLS(특수) | workspace × account × role |
| projects | RLS | slug, current_rev, published_rev, archived_at |
| spec_versions | RLS | rev별 전체 spec + 적용 ops + message + author + via |
| module_installs | RLS | 워크스페이스별 켜진 모듈과 설정 |
| records | RLS | 모듈 데이터(JSONB) + version + subject_id(대상 학생 등) + deleted_at |
| record_history | RLS | records 변경 전 스냅샷(버전별) → `core.record_restore`로 롤백 |
| tool_runs | RLS | 모든 쓰기 도구 실행 기록, undo 호출 |
| flow_runs (0003) | RLS | 자동화 실행: flow_id, rev, trigger, event, status(done/failed/waiting/skipped/rejected), steps(단계별 결과·run_id), waiting(승인 대기 호출), dedupe_key(예약 분 단위 1회) |
| records.n·files.n (0005) | — | 정수 짧은 id(identity). 2.x 화면의 정수 id |
| templates (0004) | RLS(특수) | 읽기: 우리 채널 것 + 공개(삭제 안 된) 것, 쓰기: 우리 채널만. spec + modules + visibility + uses. workspaces.plan(free/pro/academy) 컬럼 추가 |
| files (0002) | RLS | 업로드 파일 메타(name, mime, size, sha256, key, audience staff/members, deleted_at). 바이트는 `storage.py`(로컬 `STUDIO_FILES_DIR`, 나중에 S3 호환으로 교체) |

## 기존 AIMON 2.x 화면 (D-022)

```
web/app/(aimon)/v2/**      2.x 화면 원본 (root layout·globals.css·v2.css·Tailwind 별도)
web/app/(aimon)/v2/embed   블록용: /v2/embed/<home_focus|week|tasks|class_boards|student_app|teacher_app>?ws=<채널>
web/app/(studio)/**        STUDIO 화면 (기존)
web/app/(studio)/aimon/[ws] 'AIMON 화면' 열기: 로그인돼 있으면 /aimon/enter, 아니면 채널 기억 후 2.x 로그인
api/studio/aimon/orm.py    SQLAlchemy 모양 호환 세션 → records (module aimon, kind=테이블명; Student=students.student)
api/studio/aimon/deps.py   get_db: 세션·채널·경로 권한·쓰기 = tool run aimon.* (undo aimon.restore)
api/studio/aimon/legacy/   2.x 라우터·모델·파서 (import만 바꿈), seeds/ (2.x 데모 시드)
api/studio/aimon/auth_compat.py  /aimon/enter, /aimon/channel/{ws}, /auth/student-login, /auth/admin-login, /student/auth/*
```

| 모듈 | 도구 | 블록 |
|---|---|---|
| aimon | restore (2.x 화면 작업 되돌리기) | aimon.home_focus, aimon.week, aimon.tasks, aimon.class_boards(학생), aimon.student_app(학생), aimon.teacher_app(강사) |

## 모듈 표

| 모듈 | 상태 | 도구 | 블록 | 이벤트 |
|---|---|---|---|---|
| students | ✓ 3단계 | student_create/update/delete/list/get, set_status, link_account, me, roster | students.roster(강사), students.me_card(학생·학부모) | student_created/updated/deleted, status_changed |
| calendar | ✓ 3단계 | event_create/update/delete/list/get, event_move, range, dday | calendar.month, calendar.agenda, calendar.dday(공개 가능) | event_created/updated/deleted, event_moved |
| checklist | ✓ 3단계 | list_create/update/delete/list/get, item_add, item_check, item_remove, open | checklist.today | list_*, item_checked, list_completed |
| memo | ✓ 3단계 | memo_create/update/delete/list/get, board (강사 메모는 share_with_student 전까지 학생 비공개) | memo.board | memo_* |
| timer | ✓ 3단계 | start, stop, session_discard, summary (설정: daily_goal_minutes, max_session_hours) | timer.study, timer.week | started, stopped |
| core | ✓ 1단계 | workspace_get/rename, member_list/add/remove/restore, module_catalog/install/uninstall/configure, project_list/create/archive/unarchive, spec_get/view/history/validate/patch/restore/publish/unpublish, record_restore, record_restore_many | — | — |
| bank | ✓ 5단계 | item_create/update/delete/list/get, search, stats (직원 전용; rights internal/own/licensed) | bank.stats(강사) | item_* |
| paper | ✓ 5단계 | paper_create/update/delete/list/get, render (reportlab A4 1단·2단, 원본 이미지 그대로 배치, verify=%PDF) | — | paper_* |
| grade | ✓ 5단계 | mark(직접 ○/✗·부분 점수), regrade. 채점 규칙은 AIMON 2.x `norm_answer`/`gradable`/`grade_attempt` 이식(`grade_marks`) | — | grade.graded |
| solve | ✓ 5단계 | assign, unassign, list, get(채점 전 정답·해설 숨김), submit(임시 저장/제출→자동 채점→verify) | solve.todo(학생·학부모), solve.recent(강사) | solve.assigned/submitted |
| fix | ✓ 5단계 | schedule, cancel, due, result(답으로 자동 확인 또는 맞음/틀림), make_paper(PATCH 학습지+내주기), unmake_paper. 설정 review_days [1,3,7], auto_schedule | fix.today | fix.scheduled/reviewed |
| report | ✓ 5단계 | build(실제 기록: 수업·과제·공부 시간·학습지·단원 정답률·복습), comment, publish(irreversible, 공유 토큰), unpublish, delete/list/get(학생·학부모는 공유된 것만) | report.latest | report.built/published |
| class | ✓ 다듬기 | lesson_create/update/delete/list/get(자료 file_ids·학생 student_ids·summary), ink_save(쪽마다 획 배열, 0..1 좌표, version 충돌 409), ink_clear, render(판서본 PDF: 원본 PDF 쪽 + 획을 벡터로 합침, 사진은 한 쪽), publish/unpublish(학생만, 학부모 불가). 파일 접근: 공개된 자기 수업의 자료·판서본만 | class.recent | class.ink_saved/published |
| flow | ✓ 6단계 (core) | run(수동), runs, approve(irreversible), reject, recipes, recipe_build | — | — |
| coach | ✓ 7단계 | note_create/update/delete/list/get(기억 메모, 만료), today(역할별 오늘), suggest_scan, suggestions, suggestion_accept(제안 실행, 되돌리기는 unaccept가 내부 실행들을 역순으로 되돌림), suggestion_dismiss(_many). 설정 wrong_pile/late/report_days/promote_after. 리스너: grade.graded·fix.reviewed → 그 학생 살펴보기 | coach.today, coach.suggestions | coach.suggested/accepted |
| platform | ✓ 8단계 (core) | template_save(데이터 id 제거)/delete/restore/share/list, project_from_template(모듈 설치+프로젝트 생성 한 묶음, 되돌리기=undo_runs), undo_runs, usage(플랜 한도) | — | template_saved, project_started |
| class | 보류 | 판서(PDF 위 필기)는 FLOW·PERSONAL AI 뒤로 미룸 (D-014) | | |

`modules/kit.py`의 `crud()`가 records 기반 표준 도구 5종(create/update/delete/list/get)을 만든다. 접근 규칙: 직원(owner/teacher/assistant)은 전부, 학생은 본인 프로필(subject_id)·본인이 만든 것, 학부모는 자녀 것 읽기만. `student_may`: none/own/subject.

## 웹 (web/)

- Next.js 16 App Router, 클라이언트 컴포넌트. 브라우저는 같은 출처 `/api/*`로 호출 → `next.config.mjs` rewrite → API(:8000). 세션은 httpOnly 쿠키.
- 화면: `/login`, `/`(내 공간·채널 만들기), `/w/{slug}`(프로젝트·모듈 켜기·학생·구성원·실행 기록/되돌리기), `/w/{slug}/p/{id}`(편집기), `/w/{slug}/p/{id}/view`(역할별 화면, `core.spec_view`), `/c/{ws}/{project}`(공개 페이지), `/w/{slug}/edu`(교육: 문제은행·학습지·채점·오답 복습·리포트 탭), `/w/{slug}/solve/{id}`(학생 풀이·빨간펜 ○/✗, 강사 직접 채점), `/w/{slug}/report/{id}`(총평·학부모 링크), `/r/{ws}/{token}`(로그인 없는 리포트 링크, API `GET /public/{ws}/report/{token}`).
- 파일: `POST /w/{slug}/files`(multipart, PDF·이미지, 30MB), `GET /w/{slug}/files/{id}`(직원·members 공개·올린 사람, 학생은 자기 과제·복습에 들어간 문항/학습지 파일만, 해설은 채점 후).
- 편집기: 팔레트(레지스트리 블록 중 페이지 audience에 맞고 켜진 모듈) → 드래그/클릭 → `lib/patch.ts`가 JSON Patch 생성 → `core.spec_patch(base_rev)`. 블록 props 폼은 레지스트리의 props JSON Schema로 자동 생성(`SchemaForm`). 토스트 되돌리기 = `/runs/{id}/undo`. 이력에서 "이 버전으로" = `core.spec_restore`. 게시는 확인 대화상자 후 `approved=true`.
- 블록 렌더러(`components/blocks.tsx`)는 블록의 data_tool(read 도구)로 데이터를 읽고, 체크·타이머·메모 추가 같은 동작도 실제 도구를 호출한다. 편집기·미리보기·역할별 화면·공개 페이지가 같은 렌더러(`SiteView`)를 쓴다.

## 에이전트 (4단계, 구현됨)

- `agent/parse.py`: 학생 이름(기존 assist_parse 이식, 성 없이 이름만 + 조사), 날짜(오늘/내일/모레, 요일, 다음 주, M월 D일, M/D), 시간(오전/오후/저녁, 반, 분, 숫자만 1~8시는 오후), 색 이름.
- `agent/planner.py`: 규칙 순서 — 모듈 켜기/끄기 → 학생 상태 → 학생 등록 → 일정 옮기기 → 일정 추가 → 체크리스트 → 메모 → 타이머 목표 → 테마 → 제목 → 페이지 만들기(+기본 블록) → 블록 추가/빼기. 필요한 모듈은 `core.module_install`을 계획 앞에 자동으로 넣는다(의존 순서). 화면 변경은 하나의 `core.spec_patch`로 모은다. 모호한 학생은 질문(questions)으로 돌려준다.
- `agent/llm.py`: 규칙이 못 알아들을 때만. `STUDIO_LLM=anthropic` + 자격 증명이 있을 때 Claude(`claude-opus-5-5`, structured output JSON, server-side fallback)에 레지스트리 도구 목록·현재 spec·명단을 주고 도구 호출만 제안받는다. 없는 도구는 버린다. 제안도 같은 미리보기·권한 검사를 거친다.
- API: `POST /w/{slug}/agent/plan {text, project_id?, page_id?}` → 단계 + 실제 미리보기 결과 + 막히는 이유(error). `POST /w/{slug}/agent/execute {text, steps}` → 원자 실행(via=agent, note=요청 문장). `POST /w/{slug}/runs/undo {run_ids}` → 계획 전체 되돌리기(최신부터, 전부 또는 전무).
- 권한: ctx는 부른 사람의 역할 그대로(via만 agent). 학생이 "학생 추가"를 요청하면 계획은 나오지만 미리보기·실행에서 403.
- 실행기 수정: 배치 사전 검사에서 모듈 켜짐 검사는 건너뛰고 실제 실행 순서에서 검사(같은 계획 안에서 모듈을 켜고 바로 쓰는 경우).
- 웹: `components/AgentBox.tsx` — 워크스페이스와 편집기 상단의 "말하기" 입력창. 계획 카드 → 실행 → "전부 되돌리기".

### 원래 설계 메모

1. 입력: 자연어 + 현재 Spec + 레지스트리 manifest(도구 스키마) + 호출자 역할.
2. 출력: **계획(plan)** = 도구 호출 목록(`Call[]`) + 사람이 읽을 요약. 코드·SQL 생성 없음.
3. 계획은 `runtime.preview`로 실제 결과를 미리 보여 주고, 승인 시 `runtime.execute(approved=True)`로 원자 실행. 실행 후 `verify`. 결과는 `tool_runs`에 `via=agent`.
4. 파서 우선(기존 `assist_parse.py` 방식), 필요할 때만 LLM. 모델 비종속(LLM 어댑터 인터페이스).
5. 정답지 세트(요청 → 기대 계획)로 회귀 테스트.

## 자동화 FLOW (6단계, 구현됨)

- 저장: 프로젝트 spec의 `flows[]`(현재 rev 기준, `enabled`가 스위치). 편집기 자동화 탭·에이전트·레시피가 모두 `core.spec_patch`로 같은 곳을 고친다.
- 트리거: `event`(도구가 `ctx.emit`한 이벤트, `where`로 payload 일치), `schedule`(cron 5칸, KST, `python -m studio.flow.scheduler` 또는 API 안 백그라운드 스레드(`STUDIO_SCHEDULER=1`, 간격 `STUDIO_SCHEDULER_EVERY`)가 20초마다 `tick`, (워크스페이스, flow, 분) 슬롯 유일), `manual`(`flow.run`).
- 단계: `tool` + `input`(템플릿 `{{event.subject_id}}`, `{{today}}`, `{{days_ago_6}}`, `{{item.id}}`, `{{steps.s1.outputs}}`) + `when`(안전한 미니 식: 비교·and/or/not·len, eval 없음) + `for_each`(`students.active` 또는 목록 경로).
- 실행: `runtime.execute`가 끝날 때 이벤트를 `flow.engine.dispatch`로 넘김 → 채널 소유자 권한, via=flow, `flow=True` 도구만, 각 호출은 tool_runs에 기록되어 하나씩 되돌릴 수 있음. 단계 실패 시 그 단계만 롤백되고 run은 failed. irreversible 단계(예: report.publish)는 run을 waiting으로 두고 `flow.approve`(그 자체도 irreversible) 후 이어서 실행. flow가 일으킨 이벤트는 깊이 3까지만 다른 flow를 부름.
- 레시피(`flow/recipes.py`): weekly_report, patch_on_wrong, welcome_checklist, low_score_memo → 일반 flow JSON + 필요한 모듈.

## 개인 AI (7단계, 구현됨)

- 강사 비서·학생 코치는 별도 AI 경로가 아니라 `coach` 모듈 도구 + 에이전트 규칙이다. 권한 = 부른 사람의 역할(학생은 자기 것만, 학부모는 자녀 것 읽기만).
- 기억: 설정 = spec, 사실 = 그때그때 읽기 도구, 맥락 = `coach.note`(만료일, 작성자, 학생별).
- 모듈 리스너(`Module.listeners`): 이벤트에 붙는 내장 반응. FLOW dispatch가 모듈이 켜져 있을 때만 via=flow·소유자 권한으로 부르고, 실패해도 원래 동작은 안 깨진다(SAVEPOINT).
- 중첩 실행: 도구 안에서 `runtime.execute`를 다시 부를 수 있다(제안 승인). 바깥 run_id를 보존하고, 이벤트는 가장 바깥 실행에서 한 번만 자동화로 넘긴다.

