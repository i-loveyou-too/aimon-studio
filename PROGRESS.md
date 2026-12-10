# PROGRESS.md — 완료 · 미완료 · 다음 작업

마지막 갱신: 2026-12-10 (4단계 AGENT 완료)

## 현재 위치

**1 FOUNDATION ☑ · 2 STUDIO ☑ · 3 BASIC ☑ · 4 AGENT ☑ → 5단계 EDUCATION 착수.** API 테스트 48개 + 브라우저 e2e 2개 통과(TEST.md).

## 완료

- [x] 기존 mathcheck `aimon2-integrate`(12fc8fd) 분석 → LEGACY.md
- [x] 저장소 `i-loveyou-too/aimon-studio`, 문서 8종
- [x] api: 계정·세션, 개인 공간, 채널, 구성원·역할, RLS 격리
- [x] api: Spec 스키마·검증, JSON Patch, 버전·복원·게시·공개 조회, 역할별 보기(`core.spec_view`)
- [x] api: 모듈 레지스트리 + 도구 실행기(미리보기·승인·원자 실행·verify·기록·undo·이벤트 수집)
- [x] api: BASIC 모듈 students/calendar/checklist/memo/timer (`modules/basic.py`, 공통 `modules/kit.py`)
- [x] AGENT: 규칙 계획기(학생·일정·체크리스트·메모·타이머·테마·제목·페이지·블록) + LLM 폴백 어댑터 + plan/execute/전부 되돌리기 API + "말하기" 입력창, 정답지 16건
- [x] web: 로그인·가입, 내 공간, 워크스페이스(프로젝트·모듈·학생·구성원·실행 기록), 블록 편집기(드래그 앤 드롭·클릭 추가·이동·props 폼·섹션 배치·페이지 추가·테마·이력 복원·토스트 되돌리기·게시), 역할별 화면, 공개 페이지

## 미완료 (단계 순)

- [ ] 5 EDUCATION · 6 FLOW · 7 PERSONAL AI · 8 PLATFORM (ROADMAP.md)
- [ ] web: 모바일 편집기 레이아웃(지금은 데스크톱 3단), 블록 키보드 이동

## 다음 작업 (바로 이어서 할 것)

1. **5 EDUCATION** 선행: 파일 저장소(`files` 테이블 + 로컬 디스크 `STUDIO_FILES_DIR`, 나중에 S3 호환으로 교체 가능한 인터페이스, workspace_id + RLS, 업로드/다운로드 API).
2. `bank` 모듈: 문항(원본 이미지/PDF 페이지 파일 + 메타: 출처·번호·배점·정답·형식·단원·난이도·정답 확인 상태), 기존 `v2_mock.py`의 `norm_answer`/`gradable` 이식.
3. `grade` 모듈: 기존 `grade_attempt`·`grade_for` 이식(+ 기존 테스트 케이스 이식), 학습지/시험 응시(attempt) 채점.
4. `paper`(학습지 PDF 생성: pypdf/reportlab, 문항 이미지 배치 1단·2단), `solve`(학생 웹 풀이: 답 입력·제출), `fix`(오답 → 복습 예약 1·3·7일), `report`(기간 리포트 + 학부모 링크), `class`(판서는 마지막).
5. 각 모듈 블록 + 에이전트 규칙("윤지 오답 FIX 내줘", "이번 주 리포트 만들어줘").

## 알려진 이슈·메모

- 컨테이너에서 PostgreSQL은 `sudo service postgresql start`로 켜야 함.
- `next start` 재시작 시 이전 프로세스가 3000번을 잡고 있으면 새 빌드 청크를 못 찾음 → 이전 next-server 종료 후 실행.
- 운영 배포 설정 없음(승인 전 금지).
- LLM 폴백은 기본 꺼짐. 켜려면 `STUDIO_LLM=anthropic` + `ant auth login`(또는 ANTHROPIC_API_KEY). 키가 없으면 규칙 계획기만 동작.
