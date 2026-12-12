import { apiFetch } from "@/lib/api";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://127.0.0.1:8000";

export type AssignmentStatus = "pending" | "late" | "review" | "resubmit" | "done";

export type Submission = {
  id: number;
  file_name: string;
  content_type: string;
  size: number;
  created_at: string;
  submitted_at?: string | null;
  submitted_by?: "student" | "teacher";
  /** 한 번에 낸 파일끼리 같은 값: 제출 이력을 날짜별로 묶을 때 써요. */
  batch_at?: string | null;
  /** 선생님이 마지막으로 확인한 뒤 학생이 새로 낸 파일 */
  is_new?: boolean;
  /** 방금 낸 묶음(확인 전)만 학생이 취소할 수 있어요. */
  can_cancel?: boolean;
};

export type Assignment = {
  id: number;
  student_id: number;
  lesson_id: number | null;
  lesson_label: string | null;
  title: string;
  description: string | null;
  due_at: string;
  status: AssignmentStatus;
  late_days: number | null;
  teacher_memo: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
  teacher_completed_at?: string | null;
  files_label: string;
  submissions: Submission[];
  /** 선생님이 아직 확인하지 않은 학생 제출 파일 수 */
  new_submission_count?: number;
  kind: "basic" | "mock";
  mock_ready?: boolean;
  mock_exam_title?: string | null;
  /** 모의고사 시험지(·결과를 낸 뒤 해설지). 답안 입력 화면에 가지 않아도 열고 받을 수 있어요. */
  mock_files?: { id: number; purpose: "paper" | "solution"; file_name: string; content_type: string; size: number }[];
  series?: "FIX" | "PATCH" | null;
  series_no?: number | null;
  source_label?: string | null;
  textbook_id?: number | null;
  textbook_label?: string | null;
  materials?: Material[]; // 선생님이 같이 준 PDF·사진
  hidden_at?: string | null; // 숨김: 학생·학부모에게 안 보임
  cancelled_at?: string | null; // 취소
  cancel_reason?: string | null;
  priority?: "high" | "low" | null;
  textbook_range?: { unit: string | null; page_from: number | null; page_to: number | null; problems: string | null } | null;
};

export type Material = { id: number; file_name: string; content_type: string; size: number };

export type AdminAssignment = Assignment & {
  student_name: string;
  submit_rate_4w: number | null;
  usual_timing: string | null;
};

export type DayItem = {
  kind: "school" | "academy" | "self" | "lesson" | "exam" | "etc" | string;
  title: string;
  note: string | null;
  start: string;
  end: string | null;
  lesson_id: number | null;
  schedule_item_id: number | null;
};

export type WeekDay = {
  date: string;
  has_lesson: boolean;
  has_due: boolean;
  has_exam: boolean;
  items: DayItem[];
};

export type Week = { start: string; today: string; days: WeekDay[] };

export type Exam = { id: number; title: string; date: string; days_left: number };

export type LessonBrief = {
  id: number;
  starts_at: string;
  ends_at: string;
  subject: string;
  title: string;
  session_no: number | null;
};

export type Feedback = {
  understanding: number | null;
  good: string | null;
  fix: string | null;
  wrong_items: string[];
  wrong_note: string | null;
  next_prep: string | null;
};

export type LessonDetail = LessonBrief & {
  topics: string | null;
  materials: string | null;
  feedback: Feedback | null;
  assignments: Assignment[];
  next_lesson: LessonBrief | null;
};

export type FeedbackState = "none" | "draft" | "published";

export type AdminLessonRow = LessonBrief & {
  student_id: number;
  student_name: string;
  feedback_state: FeedbackState;
  assignment_count: number;
  open_assignment_count: number;
};

export type AdminFeedback = Feedback & {
  private_memo: string | null;
  is_published: boolean;
  updated_at: string | null;
};

export type AdminLessonDetail = AdminLessonRow & {
  topics: string | null;
  materials: string | null;
  feedback: AdminFeedback | null;
  assignments: Assignment[];
};

export type FeedbackInput = {
  understanding: number | null;
  good: string;
  fix: string;
  wrong_items: string[];
  wrong_note: string;
  next_prep: string;
  private_memo: string;
  is_published: boolean;
};

export type LessonInput = {
  student_id: number;
  starts_at: string;
  ends_at: string;
  subject: string;
  title: string;
  session_no?: number | null;
  topics?: string;
  materials?: string;
  repeat_weeks?: number;
};

export type ReportListItem = {
  id: number;
  student_id: number;
  student_name: string;
  title: string;
  period_start: string;
  period_end: string;
  is_published: boolean;
  published_at: string | null;
};

export type LessonReportListItem = {
  lesson_id: number;
  title: string;
  subject: string;
  starts_at: string;
  session_no: number | null;
};

export type LessonReport = LessonReportListItem & {
  topics: string | null;
  good: string | null;
  fix: string | null;
  next_prep: string | null;
  understanding: number | null;
  wrong_items: string[];
};

export type ReportSummary = {
  mocks: number;
  lessons: number;
  assignments: number;
  on_time: number;
  late: number;
  missing: number;
  waiting: number;
  teacher_completed?: number;
  avg_understanding: number | null;
  wrong_items: number;
};

export type ReportLesson = {
  id: number;
  starts_at: string;
  subject: string;
  title: string;
  session_no: number | null;
  topics: string | null;
  understanding: number | null;
  good: string | null;
  fix: string | null;
  next_prep: string | null;
  wrong_items: string[];
  mocks?: string[];
};

export type ReportAssignment = {
  id: number;
  title: string;
  due_at: string;
  status: AssignmentStatus;
  late_days: number | null;
  submitted_at: string | null;
  submitted_late: boolean;
  teacher_completed_at?: string | null;
};

export type Report = ReportListItem & {
  teacher_comment: string | null;
  summary: ReportSummary;
  lessons: ReportLesson[];
  assignments: ReportAssignment[];
  mocks: ReportMock[];
  mock_trend: MockTrend | null;
};

/* ---------------------------------------------------------------- 모의고사 */

export type NoteCause = "concept" | "calc" | "reading" | "time" | "etc";
export const CAUSE_LABEL: Record<NoteCause, string> = {
  concept: "개념 부족",
  calc: "계산 실수",
  reading: "조건 해석",
  time: "시간 부족",
  etc: "기타",
};

export type MockFile = { id: number; purpose: string; file_name: string; content_type: string; size: number; created_at: string };

export type MockQuestionInput = {
  no: number;
  answer: string;
  form: "choice" | "short" | "essay";
  points: number | null; // null = 배점 모름
  area: string | null;
  unit: string | null;
  qtype: string | null;
  public_rate: number | null;
  answer_status?: "verified" | "unverified"; // unverified = 확인 필요, never auto graded
  big_unit?: string | null;
  concept?: string | null;
  difficulty?: string | null;
  source_note?: string | null;
};

export type QuestionStat = {
  no: number;
  rate: number | null;
  basis: string | null;
  own_rate: number | null;
  own_n: number;
  public_rate: number | null;
  difficulty: string | null;
};

export type ExamStats = { takers: number; detailed_takers: number; average: number | null; questions: QuestionStat[] };

export type MockExamKind = "official" | "private" | "class";

export type MockExamRow = {
  id: number;
  title: string;
  held_on: string | null;
  kind: MockExamKind;
  kind_label: string;
  subject: string;
  elective: string | null;
  question_count: number;
  total_points: number;
  has_cuts: boolean;
  takers: number;
  owner_student_id?: number | null; // 개인 맞춤 시험지
  owner_name?: string | null;
  source?: string | null;
  record_only?: boolean;
  scored?: boolean;
  unverified_count?: number;
};

export type MockExamDetail = MockExamRow & {
  grade_cuts: (number | null)[]; // 모르는 등급은 null
  memo: string | null;
  questions: MockQuestionInput[];
  files: MockFile[];
  stats: ExamStats;
};

export type MockExamInput = {
  title: string;
  held_on: string | null;
  kind: MockExamKind;
  subject: string;
  elective: string | null;
  grade_cuts: (number | null)[]; // 모르는 등급은 null
  memo: string | null;
  questions: MockQuestionInput[];
  owner_student_id?: number | null;
  source?: "manual" | "import" | "record" | null;
};

export type Mark = {
  no: number;
  form: "choice" | "short";
  points: number;
  area: string | null;
  unit: string | null;
  mine: string | null;
  correct: boolean | null;
};

export type MockNote = {
  no: number;
  cause: NoteCause | null;
  cause_label: string | null;
  first_try: string | null;
  error_point: string | null;
  right_way: string | null;
  retry: "ok" | "help" | null;
  teacher_check: string | null;
  updated_at: string | null;
};

export type MockTask = {
  result_modes: ("answers" | "score" | "files")[];
  note_mode: "required" | "optional" | "none";
  note_scope: "wrong" | "picked";
  note_items: number[];
  result_due_at: string;
  note_due_at: string | null;
};

export type MockAttempt = {
  id: number;
  status: "draft" | "submitted" | "resubmit" | "confirmed";
  answers: Record<string, string>;
  reported_score: number | null;
  reported_grade: number | null;
  std_score: number | null;
  percentile: number | null;
  minutes: number | null;
  result_submitted_at: string | null;
  note_submitted_at: string | null;
  is_shared: boolean;
  version: number;
};

export type Similar = {
  question_id: number;
  exam_id: number;
  exam_title: string;
  no: number;
  points: number;
  unit: string | null;
  rate: number | null;
  difficulty: string | null;
  paper_file_id: number | null;
};

export type AreaRow = { area: string; got: number; total: number; correct?: number; count?: number };
export type PointsRow = { points: number; correct: number; count: number };
export type WrongRow = {
  no: number;
  points: number;
  area: string | null;
  unit: string | null;
  mine: string | null;
  rate: number | null;
  basis: string | null;
  difficulty: string | null;
  cause: NoteCause | null;
  cause_label: string | null;
};

export type MockResult = {
  attempt_id: number;
  exam_id: number;
  exam_title: string;
  taken_on: string | null;
  detailed: boolean;
  score: number | null;
  total: number;
  grade: number | null;
  percentile: number | null;
  std_score: number | null;
  minutes: number | null;
  average: number | null;
  takers: number;
  prev_score: number | null;
  prev_title: string | null;
  areas: AreaRow[];
  by_points: PointsRow[];
  wrong: WrongRow[];
  teacher_note: string | null;
  scored?: boolean; // false: show 정답 개수·정답률
  correct_count?: number;
  graded_count?: number;
  unverified_count?: number;
};

export type ExamBrief = {
  id: number;
  title: string;
  held_on: string | null;
  kind_label: string;
  elective: string | null;
  question_count: number;
  total_points: number;
  paper_file_id: number | null;
  solution_file_id: number | null;
};

export type StudentMock = {
  assignment: Assignment;
  exam: ExamBrief;
  task: MockTask;
  attempt: MockAttempt;
  questions: Mark[];
  provisional_score: number | null;
  note_targets: number[];
  notes: MockNote[];
  files: MockFile[];
  similar: Record<string, Similar[]>;
  result: MockResult | null;
};

export type MockAttemptRow = {
  id: number;
  assignment_id: number | null;
  student_id: number;
  student_name: string;
  exam_id: number;
  exam_title: string;
  status: MockAttempt["status"];
  is_shared: boolean;
  score: number | null;
  total: number;
  grade: number | null;
  detailed: boolean;
  wrong_count: number | null;
  taken_at: string | null;
  note_state: "none" | "waiting" | "in";
  summary: string;
  scored?: boolean;
  correct_count?: number | null;
  graded_count?: number | null;
  record_only?: boolean;
  private_exam?: boolean;
};

export type MockAttemptDetail = MockAttemptRow & {
  exam: ExamBrief;
  task: MockTask | null;
  attempt: MockAttempt;
  marks: Mark[];
  answer_key: Record<string, string>;
  stats: ExamStats;
  auto_score: number | null;
  computed_grade: number | null;
  key_changed: boolean;
  note_targets: number[];
  notes: MockNote[];
  files: MockFile[];
  similar: Record<string, Similar[]>;
  result: MockResult;
  teacher_note: string | null;
  private_memo: string | null;
  assignment_memo: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  shared_at: string | null;
  history: { actor: string; what: string; created_at: string }[];
};

export type TrendPoint = {
  attempt_id: number;
  exam_title: string;
  kind: MockExamKind;
  taken_on: string | null;
  score: number | null;
  total: number;
  grade: number | null;
  percentile: number | null;
  detailed: boolean;
  wrong_count: number | null;
  areas: AreaRow[];
};

export type MockTrend = {
  points: TrendPoint[];
  by_points: PointsRow[];
  weak_units: { unit: string; exams: number; items: string[] }[];
  causes: { cause: NoteCause; label: string; count: number }[];
};

export type ReportMock = {
  attempt_id: number;
  exam_title: string;
  taken_on: string | null;
  score: number | null;
  total: number;
  grade: number | null;
  percentile: number | null;
  prev_score: number | null;
  prev_title: string | null;
  average: number | null;
  takers: number;
  wrong: WrongRow[];
  areas: AreaRow[];
  teacher_note: string | null;
  correct_count?: number;
  graded_count?: number;
};

export type MockAssignInput = {
  client_request_id?: string;
  student_id: number;
  exam_id?: number | null;
  lesson_id?: number | null;
  title?: string;
  description?: string;
  result_modes: MockTask["result_modes"];
  note_mode: MockTask["note_mode"];
  note_scope: MockTask["note_scope"];
  note_items: number[];
  result_due_at: string;
  note_due_at?: string | null;
};

/** Error thrown by send(): status is the HTTP code; data carries structured detail (e.g. a duplicate student). */
export type ApiError = Error & { status?: number; data?: Record<string, unknown> };

function fallbackMessage(status: number): string {
  if (status === 401 || status === 403) return `로그인이 필요하거나 권한이 없어요 (${status}). 다시 로그인해 주세요.`;
  if (status === 413) return "파일이 너무 커요 (413). 더 작은 파일로 올려 주세요.";
  if (status === 502 || status === 503 || status === 504) return `서버에 닿지 못했어요 (${status}). 잠시 뒤 다시 해 주세요.`;
  if (status >= 500) return `서버 오류가 났어요 (${status}). 잠시 뒤 다시 해 주세요.`;
  return `처리하지 못했어요 (${status}). 잠시 뒤 다시 해 주세요.`;
}

async function send<T>(path: string, method: string, body?: unknown | FormData): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    credentials: "include", // 1.0 cookie sessions guard /v2/students/* and /v2/admin/*
    headers: isForm || body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    cache: "no-store",
  });
  if (!res.ok) {
    let message = fallbackMessage(res.status);
    let extra: Record<string, unknown> | null = null;
    try {
      const data = (await res.json()) as { detail?: unknown };
      if (typeof data.detail === "string") message = data.detail;
      else if (Array.isArray(data.detail) && data.detail.length) {
        // FastAPI's field errors: say which value was refused instead of a generic line
        const first = data.detail[0] as { loc?: (string | number)[]; msg?: string };
        const where = (first.loc ?? []).filter((x) => x !== "body").join(" › ");
        message = `보낸 값 중 받을 수 없는 것이 있어요 (${where || "입력"}: ${first.msg ?? "형식 오류"}). 새로고침 후 다시 해 주세요.`;
      } else if (data.detail && typeof data.detail === "object" && "message" in data.detail) {
        extra = data.detail as Record<string, unknown>;
        if (typeof extra.message === "string") message = extra.message;
      }
    } catch {
      /* not JSON (proxy or crash page): keep the status-based message */
    }
    const err = new Error(message) as ApiError;
    err.status = res.status;
    if (extra) err.data = extra;
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function filesForm(fields: Record<string, string>, key: string, files: File[]): FormData {
  const form = new FormData();
  Object.entries(fields).forEach(([k, v]) => form.append(k, v));
  files.forEach((f) => form.append(key, f));
  return form;
}

export const mock = {
  fileUrl: (studentId: number, id: number, download = false) =>
    `${API_BASE_URL}/v2/students/${studentId}/mock-files/${id}${download ? "?download=true" : ""}`,
  adminFileUrl: (id: number) => `${API_BASE_URL}/v2/admin/mock-files/${id}`,

  // student
  view: (studentId: number, assignmentId: number) => send<StudentMock>(`/v2/students/${studentId}/mock/${assignmentId}`, "GET"),
  saveResult: (
    studentId: number,
    assignmentId: number,
    body: {
      answers: Record<string, string>;
      reported_score: number | null;
      reported_grade: number | null;
      std_score: number | null;
      percentile: number | null;
      minutes: number | null;
      submit: boolean;
    },
  ) => send<StudentMock>(`/v2/students/${studentId}/mock/${assignmentId}/result`, "PUT", body),
  saveNote: (
    studentId: number,
    assignmentId: number,
    no: number,
    body: { cause: NoteCause | null; first_try: string; error_point: string; right_way: string; retry: "ok" | "help" | null },
  ) => send<StudentMock>(`/v2/students/${studentId}/mock/${assignmentId}/notes/${no}`, "PUT", body),
  submitNotes: (studentId: number, assignmentId: number) =>
    send<StudentMock>(`/v2/students/${studentId}/mock/${assignmentId}/notes/submit`, "POST"),
  upload: (studentId: number, assignmentId: number, purpose: "result" | "note" | "assignment", files: File[]) =>
    send<StudentMock>(`/v2/students/${studentId}/mock/${assignmentId}/files`, "POST", filesForm({ purpose }, "files", files)),
  removeFile: (studentId: number, assignmentId: number, fileId: number) =>
    send<StudentMock>(`/v2/students/${studentId}/mock/${assignmentId}/files/${fileId}`, "DELETE"),
  trend: (studentId: number) => send<MockTrend>(`/v2/students/${studentId}/mock-trend`, "GET"),

  // teacher
  exams: (q?: string, scope: "common" | "student" | "all" = "common", studentId?: number | null) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (scope !== "common") p.set("scope", scope);
    if (studentId) p.set("student_id", String(studentId));
    const qs = p.toString();
    return send<MockExamRow[]>(`/v2/admin/mock-exams${qs ? `?${qs}` : ""}`, "GET");
  },
  exam: (id: number) => send<MockExamDetail>(`/v2/admin/mock-exams/${id}`, "GET"),
  createExam: (body: MockExamInput) => send<MockExamDetail>("/v2/admin/mock-exams", "POST", body),
  updateExam: (id: number, body: MockExamInput) => send<MockExamDetail>(`/v2/admin/mock-exams/${id}`, "PUT", body),
  deleteExam: (id: number) => send<void>(`/v2/admin/mock-exams/${id}`, "DELETE"),
  examFile: (id: number, purpose: "paper" | "solution", file: File) =>
    send<MockExamDetail>(`/v2/admin/mock-exams/${id}/files`, "POST", filesForm({ purpose }, "file", [file])),
  assign: (body: MockAssignInput) => send<Assignment>("/v2/admin/mock-assignments", "POST", body),
  linkAssignment: (assignmentId: number, examId: number) =>
    send<Assignment>(`/v2/admin/assignments/${assignmentId}/link-mock-exam`, "POST", { exam_id: examId }),
  convertAssignment: (id: number, body: Omit<MockAssignInput, "student_id" | "lesson_id"> & { priority?: "high" | "normal" | "low" }) =>
    send<Assignment>(`/v2/admin/assignments/${id}/convert-to-mock`, "POST", body),
  attempts: (params: { student_id?: number | null; exam_id?: number | null } = {}) => {
    const q = new URLSearchParams();
    if (params.student_id) q.set("student_id", String(params.student_id));
    if (params.exam_id) q.set("exam_id", String(params.exam_id));
    const qs = q.toString();
    return send<MockAttemptRow[]>(`/v2/admin/mock-attempts${qs ? `?${qs}` : ""}`, "GET");
  },
  attempt: (id: number) => send<MockAttemptDetail>(`/v2/admin/mock-attempts/${id}`, "GET"),
  updateAttempt: (
    id: number,
    body: {
      version: number;
      actor?: string;
      final_score?: number | null;
      final_grade?: number | null;
      percentile?: number | null;
      std_score?: number | null;
      teacher_note?: string;
      private_memo?: string;
      note_checks?: Record<string, string>;
    },
  ) => send<MockAttemptDetail>(`/v2/admin/mock-attempts/${id}`, "PATCH", body),
  confirm: (id: number, body: { version: number; actor?: string; final_score?: number | null; final_grade?: number | null; teacher_note?: string }) =>
    send<MockAttemptDetail>(`/v2/admin/mock-attempts/${id}/confirm`, "POST", body),
  resubmit: (id: number, body: { version: number; actor?: string; memo: string }) =>
    send<MockAttemptDetail>(`/v2/admin/mock-attempts/${id}/resubmit`, "POST", body),
  share: (id: number, body: { version: number; shared: boolean }) =>
    send<MockAttemptDetail>(`/v2/admin/mock-attempts/${id}/share`, "POST", body),
  followup: (id: number, body: { question_ids: number[]; due_at: string; title?: string }) =>
    send<Assignment>(`/v2/admin/mock-attempts/${id}/followup`, "POST", body),
  adminTrend: (studentId: number) => send<MockTrend>(`/v2/admin/students/${studentId}/mock-trend`, "GET"),
};

export type ParentHome = {
  student_name: string;
  next_lesson: LessonBrief | null;
  next_exam: Exam | null;
  reports: ReportListItem[];
};

export const v2 = {
  week: (studentId: number, start?: string) =>
    apiFetch<Week>(`/v2/students/${studentId}/week${start ? `?start=${start}` : ""}`),
  assignments: (studentId: number) => apiFetch<Assignment[]>(`/v2/students/${studentId}/assignments`),
  nextExam: (studentId: number) => apiFetch<Exam | null>(`/v2/students/${studentId}/next-exam`),
  addSchedule: (
    studentId: number,
    body: { kind: string; title: string; note?: string; weekday?: number; date?: string; start_time: string; end_time: string },
  ) => apiFetch<{ id: number }>(`/v2/students/${studentId}/schedule`, { method: "POST", body }),
  lesson: (lessonId: number, studentId: number) =>
    apiFetch<LessonDetail>(`/v2/lessons/${lessonId}?student_id=${studentId}`),
  cancelSubmission: (submissionId: number, studentId: number) =>
    apiFetch<Assignment>(`/v2/submissions/${submissionId}?student_id=${studentId}`, { method: "DELETE" }),
  reports: (studentId: number) => apiFetch<ReportListItem[]>(`/v2/students/${studentId}/reports`),
  report: (studentId: number, reportId: number) => apiFetch<Report>(`/v2/students/${studentId}/reports/${reportId}`),
  lessonReports: (studentId: number) => apiFetch<LessonReportListItem[]>(`/v2/students/${studentId}/lesson-reports`),
  lessonReport: (studentId: number, lessonId: number) => apiFetch<LessonReport>(`/v2/students/${studentId}/lesson-reports/${lessonId}`),
  parentHome: (token: string) => apiFetch<ParentHome>(`/v2/parent/${encodeURIComponent(token)}`),
  parentReport: (token: string, reportId: number) =>
    apiFetch<Report>(`/v2/parent/${encodeURIComponent(token)}/reports/${reportId}`),
  fileUrl: (submissionId: number, download = false) => `${API_BASE_URL}/v2/submissions/${submissionId}/file${download ? "?download=true" : ""}`,
  adminFileUrl: (submissionId: number) => `${API_BASE_URL}/v2/admin/submissions/${submissionId}/file`,

  async submit(assignmentId: number, studentId: number, files: File[]): Promise<Assignment> {
    const form = new FormData();
    form.append("student_id", String(studentId));
    files.forEach((f) => form.append("files", f));
    const res = await fetch(`${API_BASE_URL}/v2/assignments/${assignmentId}/submissions`, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    if (!res.ok) {
      let message = "올리지 못했어요. 잠시 뒤 다시 해 주세요.";
      try {
        const data = (await res.json()) as { detail?: string };
        if (typeof data.detail === "string") message = data.detail;
      } catch {
        /* keep default */
      }
      throw new Error(message);
    }
    return (await res.json()) as Assignment;
  },

  admin: {
    assignments: () => apiFetch<AdminAssignment[]>("/v2/admin/assignments"),
    create: (body: { student_id: number; lesson_id?: number | null; title: string; description?: string; due_at: string }) =>
      apiFetch<Assignment>("/v2/admin/assignments", { method: "POST", body }),
    review: (id: number, action: "confirm" | "resubmit", memo?: string) =>
      apiFetch<Assignment>(`/v2/admin/assignments/${id}/review`, { method: "POST", body: { action, memo } }),
    reassign: (id: number, dueAt: string) =>
      apiFetch<Assignment>(`/v2/admin/assignments/${id}/reassign`, { method: "POST", body: { due_at: dueAt } }),
    lessons: (studentId: number) => apiFetch<LessonBrief[]>(`/v2/admin/students/${studentId}/lessons`),
    reportList: (studentId?: number | null) =>
      apiFetch<ReportListItem[]>(`/v2/admin/reports${studentId ? `?student_id=${studentId}` : ""}`),
    report: (id: number) => apiFetch<Report>(`/v2/admin/reports/${id}`),
    createReport: (body: { student_id: number; period_start: string; period_end: string; title?: string }) =>
      apiFetch<Report>("/v2/admin/reports", { method: "POST", body }),
    updateReport: (id: number, body: { title?: string; teacher_comment?: string; is_published?: boolean }) =>
      apiFetch<Report>(`/v2/admin/reports/${id}`, { method: "PATCH", body }),
    async deleteReport(id: number): Promise<void> {
      const res = await fetch(`${API_BASE_URL}/v2/admin/reports/${id}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) throw new Error("지우지 못했어요.");
    },
    parentLink: (studentId: number) =>
      apiFetch<{ token: string | null; created_at: string | null }>(`/v2/admin/students/${studentId}/parent-link`),
    issueParentLink: (studentId: number) =>
      apiFetch<{ token: string | null; created_at: string | null }>(`/v2/admin/students/${studentId}/parent-link`, { method: "POST" }),
    lessonList: (studentId?: number | null) =>
      apiFetch<AdminLessonRow[]>(`/v2/admin/lessons${studentId ? `?student_id=${studentId}` : ""}`),
    lessonDetail: (id: number) => apiFetch<AdminLessonDetail>(`/v2/admin/lessons/${id}`),
    createLesson: (body: LessonInput) => apiFetch<LessonBrief[]>("/v2/admin/lessons", { method: "POST", body }),
    updateLesson: (id: number, body: Partial<Omit<LessonInput, "student_id" | "repeat_weeks">>) =>
      apiFetch<AdminLessonDetail>(`/v2/admin/lessons/${id}`, { method: "PATCH", body }),
    async deleteLesson(id: number): Promise<void> {
      const res = await fetch(`${API_BASE_URL}/v2/admin/lessons/${id}`, { method: "DELETE", credentials: "include" });
      if (!res.ok) {
        let message = "지우지 못했어요.";
        try {
          const data = (await res.json()) as { detail?: string };
          if (typeof data.detail === "string") message = data.detail;
        } catch {
          /* keep default */
        }
        throw new Error(message);
      }
    },
    async saveFeedback(lessonId: number, body: FeedbackInput): Promise<void> {
      const res = await fetch(`${API_BASE_URL}/v2/admin/lessons/${lessonId}/feedback`, {
        method: "PUT",
        credentials: "include", // API는 다른 주소(포트)라서 관리자 쿠키를 꼭 같이 보내야 해요
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        let message = "저장하지 못했어요.";
        try {
          const data = (await res.json()) as { detail?: string };
          if (typeof data.detail === "string") message = data.detail;
        } catch {
          /* keep default */
        }
        throw new Error(message);
      }
    },
  },
};

/* ---------------------------------------------------------------- 시험일, D-DAY */

export type ExamKind = "naesin" | "suneung" | "mock" | "etc";
export type DdayMode = "both" | "naesin" | "suneung" | "hide";

export type ExamDate = {
  id: number;
  student_id: number;
  title: string;
  kind: ExamKind;
  kind_label: string;
  date: string;
  end_date: string | null;
  memo: string | null;
  days_left: number;
  phase: "before" | "during" | "over";
  day_no: number | null;
  days_total: number;
};

export type Dday = { mode: DdayMode; today: string; naesin: ExamDate | null; suneung: ExamDate | null; after: ExamDate[] };

export type ExamDateInput = { student_id: number; title: string; kind: ExamKind; date: string; end_date?: string | null; memo?: string | null };

export const dday = {
  get: (studentId: number) => send<Dday>(`/v2/students/${studentId}/dday`, "GET"),
  setMode: (studentId: number, mode: DdayMode) => send<Dday>(`/v2/students/${studentId}/dday-mode`, "PUT", { mode }),
  list: (studentId?: number | null, includePast = false) => {
    const q = new URLSearchParams();
    if (studentId) q.set("student_id", String(studentId));
    if (includePast) q.set("include_past", "true");
    const qs = q.toString();
    return send<ExamDate[]>(`/v2/admin/exam-dates${qs ? `?${qs}` : ""}`, "GET");
  },
  add: (body: ExamDateInput) => send<ExamDate>("/v2/admin/exam-dates", "POST", body),
  update: (id: number, body: Partial<Omit<ExamDateInput, "student_id">>) => send<ExamDate>(`/v2/admin/exam-dates/${id}`, "PATCH", body),
  remove: (id: number) => send<void>(`/v2/admin/exam-dates/${id}`, "DELETE"),
  suneung: (date: string, studentIds?: number[]) =>
    send<{ added: number; skipped: number }>("/v2/admin/exam-dates/suneung", "POST", { date, student_ids: studentIds?.length ? studentIds : null }),
};

/* ---------------------------------------------------------------- FIX / PATCH */

export type FixSource = { kind: "mock" | "lesson"; attempt_id?: number; exam_title?: string; nos?: number[]; lesson_id?: number; label?: string };

export const fixpatch = {
  next: (studentId: number) => send<{ FIX: number; PATCH: number }>(`/v2/admin/students/${studentId}/fixpatch-next`, "GET"),
  create: (body: {
    client_request_id?: string;
    student_id: number;
    series: "FIX" | "PATCH";
    name: string;
    due_at: string;
    description?: string;
    lesson_id?: number | null;
    sources?: FixSource[];
    textbook?: TextbookRange;
  }) => send<Assignment>("/v2/admin/fixpatch", "POST", body),
};

/* ---------------------------------------------------------------- 수업 메모와 AI 제안 */

export type ExamSuggestion = { attempt_id: number; exam_title: string; feedback: string; questions: number[]; evidence: string | null; flagged: boolean };
export type AssignmentSuggestion = {
  series: "FIX" | "PATCH" | "NONE";
  name: string;
  reason: string;
  attempt_id: number | null;
  exam_title: string | null;
  questions: number[];
};
export type Suggestions = {
  topics: string;
  good: string;
  fix: string;
  next_prep: string;
  wrong_items: string[];
  private_memo: string;
  exams: ExamSuggestion[];
  assignments: AssignmentSuggestion[];
};
export type AiRun = {
  id: number;
  status: "ok" | "cached" | "error";
  created_at: string;
  model: string;
  suggestions: Suggestions | null;
  warnings: string[];
  applied: Record<string, string>;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  cost_usd: number;
  latency_ms: number | null;
  cached_from_id: number | null;
};
export type LessonAi = {
  lesson_id: number;
  raw_memo: string;
  ai_enabled: boolean;
  model: string;
  linked: MockAttemptRow[];
  candidates: MockAttemptRow[];
  refs: { text: string; attempt_ids: number[] }[];
  has_note_images: boolean;
  last_run: AiRun | null;
};
export type AiUsage = {
  since: string;
  calls: number;
  cached: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  cost_usd: number;
  model: string;
  price_input_per_m: number;
  price_output_per_m: number;
};

export const lessonAi = {
  get: (lessonId: number) => send<LessonAi>(`/v2/admin/lessons/${lessonId}/ai`, "GET"),
  saveMemo: (lessonId: number, raw_memo: string) => send<LessonAi>(`/v2/admin/lessons/${lessonId}/memo`, "PUT", { raw_memo }),
  link: (lessonId: number, attempt_ids: number[]) => send<LessonAi>(`/v2/admin/lessons/${lessonId}/mocks`, "PUT", { attempt_ids }),
  run: (lessonId: number, body: { force?: boolean; include_note_images?: boolean }) => send<LessonAi>(`/v2/admin/lessons/${lessonId}/ai/run`, "POST", body),
  applied: (runId: number, keys: string[]) => send<AiRun>(`/v2/admin/ai-runs/${runId}/applied`, "POST", { keys }),
  usage: (days = 30) => send<AiUsage>(`/v2/admin/ai-usage?days=${days}`, "GET"),
};

/* ---------------------------------------------------------------- 교재 */

export type TextbookUnit = { name: string; page_from: number | null; page_to: number | null };
export type Textbook = {
  id: number;
  title: string;
  short_title: string | null;
  publisher: string | null;
  subject: string | null;
  kind: string | null;
  units: TextbookUnit[];
  memo: string | null;
  students: number;
};
export type TextbookInput = Omit<Textbook, "id" | "students">;
export type StudentTextbook = {
  link_id: number;
  role: "main" | "sub";
  position: number;
  is_active: boolean;
  started_on: string | null;
  textbook: Textbook;
  homework_count: number;
  last: { assignment_id: number; title: string; unit: string | null; page_from: number | null; page_to: number | null; problems: string | null; due_at: string } | null;
  next_page: number | null;
};
export type TextbookRange = { textbook_id: number; unit?: string | null; page_from?: number | null; page_to?: number | null; problems?: string | null };

export const textbooks = {
  list: (q?: string) => send<Textbook[]>(`/v2/admin/textbooks${q ? `?q=${encodeURIComponent(q)}` : ""}`, "GET"),
  create: (body: TextbookInput) => send<Textbook>("/v2/admin/textbooks", "POST", body),
  update: (id: number, body: TextbookInput) => send<Textbook>(`/v2/admin/textbooks/${id}`, "PUT", body),
  remove: (id: number) => send<void>(`/v2/admin/textbooks/${id}`, "DELETE"),
  ofStudent: (studentId: number) => send<StudentTextbook[]>(`/v2/admin/students/${studentId}/textbooks`, "GET"),
  mine: (studentId: number) => send<StudentTextbook[]>(`/v2/students/${studentId}/textbooks`, "GET"),
  link: (studentId: number, textbook_id: number, role: "main" | "sub") =>
    send<StudentTextbook[]>(`/v2/admin/students/${studentId}/textbooks`, "POST", { textbook_id, role }),
  updateLink: (linkId: number, body: { role?: "main" | "sub"; is_active?: boolean; position?: number }) =>
    send<StudentTextbook[]>(`/v2/admin/student-textbooks/${linkId}`, "PATCH", body),
  unlink: (linkId: number) => send<StudentTextbook[]>(`/v2/admin/student-textbooks/${linkId}`, "DELETE"),
  createAssignment: (body: { client_request_id?: string; student_id: number; lesson_id?: number | null; title?: string; description?: string; due_at: string; textbook?: TextbookRange }) =>
    send<Assignment>("/v2/admin/assignments", "POST", body),
};

/* ---------------------------------------------------------------- 학생 관리 */

export type StudentStatus = "active" | "paused" | "left";
export const STUDENT_STATUS_LABEL: Record<StudentStatus, string> = { active: "재원", paused: "휴원", left: "퇴원" };
export const STUDENT_GRADES = ["초1", "초2", "초3", "초4", "초5", "초6", "중1", "중2", "중3", "고1", "고2", "고3", "N수", "기타"] as const;

/** Light row for student pickers on every teacher screen. */
export type StudentPick = { id: number; name: string; grade: string; status?: StudentStatus };

export type StudentRow = {
  id: number;
  name: string;
  phone: string;
  phone_display: string;
  grade: string;
  school: string | null;
  status: StudentStatus;
  status_label: string;
  parent_phone: string | null;
  parent_phone_display: string | null;
  started_on: string | null;
  created_at: string | null;
};
export type StudentCounts = { total: number; active: number; paused: number; left: number };
export type StudentList = { counts: StudentCounts; grades: string[]; students: StudentRow[] };
export type StudentStatusLog = { from_status: StudentStatus | null; to_status: StudentStatus; note: string | null; actor: string | null; created_at: string };
export type StudentDetail = StudentRow & { memo: string | null; status_changed_at: string | null; status_logs: StudentStatusLog[] };
export type StudentInput = {
  name: string;
  phone: string;
  school?: string | null;
  grade?: string | null;
  parent_phone?: string | null;
  started_on?: string | null;
  memo?: string | null;
};
export type PhoneCheck = { ok: boolean; phone: string | null; existing_id?: number | null; existing_name?: string | null };
export type StudentOverview = {
  lessons_total: number;
  last_lesson: LessonBrief | null;
  next_lesson: LessonBrief | null;
  feedback_missing: number;
  assignments: Record<AssignmentStatus, number>;
  open_assignments: { id: number; title: string; status: AssignmentStatus; due_at: string }[];
  mocks: MockAttemptRow[];
  exams: ExamDate[];
  fixpatch: { assignment_id: number; title: string; status: AssignmentStatus }[];
  textbooks: { title: string; role: "main" | "sub"; is_active: boolean; next_page: number | null; homework_count: number }[];
  reports_total: number;
  reports_published: number;
  last_report: { id: number; title: string; is_published: boolean } | null;
  parent_link: boolean;
};

export const roster = {
  list: (params: { q?: string; status?: StudentStatus[]; grade?: string } = {}) => {
    const q = new URLSearchParams();
    if (params.q?.trim()) q.set("q", params.q.trim());
    if (params.status?.length) q.set("status", params.status.join(","));
    if (params.grade) q.set("grade", params.grade);
    const qs = q.toString();
    return send<StudentList>(`/v2/admin/students${qs ? `?${qs}` : ""}`, "GET");
  },
  /** Students to pick from (재원·휴원 by default). Falls back to the 1.0 list if the 2.0 one can't load. */
  picks: async (status: StudentStatus[] = ["active", "paused"]): Promise<StudentPick[]> => {
    try {
      const data = await roster.list({ status });
      return data.students.map((s) => ({ id: s.id, name: s.name, grade: s.grade, status: s.status }));
    } catch {
      const rows = await apiFetch<{ id: number; name: string; grade: string }[]>("/admin/students");
      return rows.map((s) => ({ id: s.id, name: s.name, grade: s.grade }));
    }
  },
  get: (id: number) => send<StudentDetail>(`/v2/admin/students/${id}`, "GET"),
  create: (body: StudentInput) => send<StudentDetail>("/v2/admin/students", "POST", body),
  update: (id: number, body: Partial<StudentInput>) => send<StudentDetail>(`/v2/admin/students/${id}`, "PATCH", body),
  setStatus: (id: number, status: StudentStatus, note?: string) =>
    send<StudentDetail>(`/v2/admin/students/${id}/status`, "POST", { status, note: note || null }),
  phoneCheck: (phone: string, excludeId?: number) => {
    const q = new URLSearchParams({ phone });
    if (excludeId) q.set("exclude_id", String(excludeId));
    return send<PhoneCheck>(`/v2/admin/students/phone-check?${q.toString()}`, "GET");
  },
  overview: (id: number) => send<StudentOverview>(`/v2/admin/students/${id}/overview`, "GET"),
};

/* ---------------------------------------------------------------- 과제 PDF 자료 */

export const materials = {
  add: (assignmentId: number, files: File[]) => send<Assignment>(`/v2/admin/assignments/${assignmentId}/materials`, "POST", filesForm({}, "files", files)),
  remove: (assignmentId: number, materialId: number) => send<Assignment>(`/v2/admin/assignments/${assignmentId}/materials/${materialId}`, "DELETE"),
  adminUrl: (id: number) => `${API_BASE_URL}/v2/admin/assignment-materials/${id}`,
  studentUrl: (studentId: number, id: number, download = false) =>
    `${API_BASE_URL}/v2/students/${studentId}/assignment-materials/${id}${download ? "?download=true" : ""}`,
};

/* ---------------------------------------------------------------- 시험지 가져오기 · 개인 시험지 · 성적만 기록 */

export type ImportRow = {
  no: number;
  form: "choice" | "short" | "essay";
  answer: string;
  answer_status: "verified" | "unverified";
  answer_from: string | null; // text | ai | manual | exam
  points: number | null;
  area: string | null;
  big_unit: string | null;
  unit: string | null;
  concept: string | null;
  qtype: string | null;
  difficulty: string | null;
  source_note: string | null;
  public_rate: number | null;
};
export type ImportMeta = {
  title: string | null;
  subject: string | null;
  held_on: string | null;
  kind: MockExamKind;
  elective: string | null;
  question_count: number | null;
  total_points: number | null;
  grade_cuts: (number | null)[]; // 모르는 등급은 null
  memo: string | null;
};
export type ImportStage = { key: string; label: string; state: "pending" | "running" | "done" | "skipped" | "failed"; detail: string | null; at: string | null };
export type ImportIssue = { code: string; message: string; nos: number[] };
export type ImportDraft = {
  id: number;
  scope: "student" | "common";
  student_id: number | null;
  student_name: string | null;
  status: "draft" | "analyzing" | "ready" | "failed" | "done";
  stages: ImportStage[];
  meta: ImportMeta;
  questions: ImportRow[];
  issues: ImportIssue[];
  notes: string[];
  error: string | null;
  files: { id: number; purpose: "paper" | "answer"; file_name: string; content_type: string; size: number }[];
  source_text: string | null;
  exam_id: number | null;
  copied_from_exam_id: number | null;
  ai_enabled: boolean;
  model: string;
  usage: { runs: number; cached: number; input_tokens: number; output_tokens: number; cost_usd: number; latency_ms: number };
  created_at: string;
  updated_at: string;
};
export type ImportDraftRow = { id: number; scope: string; student_id: number | null; title: string | null; status: ImportDraft["status"]; question_count: number; updated_at: string };
export type ImportAssign = {
  lesson_id?: number | null;
  title?: string | null;
  description?: string | null;
  result_modes: ("answers" | "score" | "files")[];
  note_mode: "required" | "optional" | "none";
  note_scope?: "wrong" | "picked";
  note_items?: number[];
  result_due_at: string;
  note_due_at?: string | null;
};
export type RecordInput = {
  title: string;
  held_on: string | null;
  question_count?: number | null;
  score?: number | null;
  grade?: number | null;
  percentile?: number | null;
  wrong_nos?: number[];
  memo?: string | null;
};

export type MockTemplate = { version: string; columns: string[]; template: string; prompt: string };

export const mockImport = {
  /** 정해진 양식과 ChatGPT 등에 붙여 넣을 요청문. 채워진 양식은 AI 없이 읽어요. */
  template: () => send<MockTemplate>("/v2/admin/mock-imports/template", "GET"),
  create: (fields: { scope: "student" | "common"; student_id?: number | null; title?: string; text?: string; question_count?: number | null; use_ai?: boolean }, paper?: File | null, answer?: File | null) => {
    const form = new FormData();
    form.append("scope", fields.scope);
    if (fields.student_id) form.append("student_id", String(fields.student_id));
    if (fields.title) form.append("title", fields.title);
    if (fields.text) form.append("text", fields.text);
    if (fields.question_count) form.append("question_count", String(fields.question_count));
    form.append("use_ai", String(fields.use_ai ?? true));
    if (paper) form.append("paper", paper);
    if (answer) form.append("answer", answer);
    return send<ImportDraft>("/v2/admin/mock-imports", "POST", form);
  },
  list: (studentId?: number | null, scope?: "student" | "common") => {
    const p = new URLSearchParams();
    if (studentId) p.set("student_id", String(studentId));
    if (scope) p.set("scope", scope);
    const qs = p.toString();
    return send<ImportDraftRow[]>(`/v2/admin/mock-imports${qs ? `?${qs}` : ""}`, "GET");
  },
  get: (id: number) => send<ImportDraft>(`/v2/admin/mock-imports/${id}`, "GET"),
  save: (id: number, meta: ImportMeta, questions: ImportRow[]) => send<ImportDraft>(`/v2/admin/mock-imports/${id}`, "PUT", { meta, questions }),
  addFile: (id: number, purpose: "paper" | "answer", file: File) => send<ImportDraft>(`/v2/admin/mock-imports/${id}/files`, "POST", filesForm({ purpose }, "file", [file])),
  fileUrl: (id: number, fileId: number) => `${API_BASE_URL}/v2/admin/mock-imports/${id}/files/${fileId}`,
  analyze: (id: number, body: { nos?: number[]; force?: boolean; text?: string | null }) => send<ImportDraft>(`/v2/admin/mock-imports/${id}/analyze`, "POST", body),
  remove: (id: number) => send<void>(`/v2/admin/mock-imports/${id}`, "DELETE"),
  copyExam: (examId: number, scope: "student" | "common", studentId?: number | null) =>
    send<ImportDraft>(`/v2/admin/mock-imports/from-exam/${examId}`, "POST", { scope, student_id: studentId ?? null }),
  finalize: (id: number, body: { meta: ImportMeta; questions: ImportRow[]; assign?: ImportAssign | null; assign_student_id?: number | null }) =>
    send<{ exam: MockExamDetail; assignment: Assignment | null; import_id: number }>(`/v2/admin/mock-imports/${id}/finalize`, "POST", body),
  record: (studentId: number, body: RecordInput) => send<MockAttemptDetail>(`/v2/admin/students/${studentId}/mock-records`, "POST", body),
};

/* ---------------------------------------------------------------- 수업 캘린더 */

export type CalItem = {
  key: string;
  kind: "lesson" | "due" | "exam";
  student_id: number;
  student_name: string;
  date: string;
  start: string | null;
  end: string | null;
  title: string;
  source?: "event" | "schedule" | "lesson" | null;
  status?: "scheduled" | "completed" | "cancelled" | "rescheduled" | null;
  status_label?: string | null;
  event_type?: string | null;
  type_label?: string | null;
  location?: string | null;
  memo?: string | null;
  schedule_id?: number | null;
  event_id?: number | null;
  original_event_id?: number | null;
  lesson_id?: number | null;
  report?: "none" | "draft" | "published" | null;
  homework: number;
  conflict: boolean;
  fixed: boolean;
  assignment_id?: number | null;
  assignment_status?: AssignmentStatus | null;
  series?: string | null;
  exam_id?: number | null;
};
export type CalendarData = { start: string; end: string; today: string; items: CalItem[] };
export type FixedSchedule = {
  id: number;
  student_id: number;
  title: string | null;
  weekday: number;
  weekday_label: string;
  start_time: string;
  end_time: string;
  effective_start_date: string;
  effective_end_date: string | null;
  location: string | null;
  is_active: boolean;
  current: boolean;
};
export type LessonChangeLog = { id: number; action: string; scope: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; reason: string | null; created_at: string };
export type LessonCreateInput = {
  student_id: number;
  mode: "fixed" | "once" | "makeup";
  date: string;
  start_time: string;
  end_time: string;
  title?: string | null;
  location?: string | null;
  memo?: string | null;
  until?: string | null;
  event_type?: "extra" | "trial" | "other";
  makeup_for?: string | null;
  allow_overlap?: boolean;
};

export const calendar = {
  get: (start: string, end: string, studentId?: number | null) =>
    send<CalendarData>(`/v2/admin/calendar?start=${start}&end=${end}${studentId ? `&student_id=${studentId}` : ""}`, "GET"),
  schedules: (studentId: number) => send<FixedSchedule[]>(`/v2/admin/calendar/schedules?student_id=${studentId}`, "GET"),
  history: (studentId: number) => send<LessonChangeLog[]>(`/v2/admin/calendar/history?student_id=${studentId}`, "GET"),
  create: (body: LessonCreateInput) => send<{ item_key: string; schedule?: FixedSchedule | null }>("/v2/admin/calendar/lessons", "POST", body),
  change: (body: { key: string; scope: "one" | "following"; new_date: string; start_time: string; end_time: string; title?: string | null; location?: string | null; reason?: string | null; allow_overlap?: boolean }) =>
    send<{ item_key: string; schedule?: FixedSchedule | null }>("/v2/admin/calendar/change", "POST", body),
  cancel: (body: { key: string; scope: "one" | "following"; kind: "cancel" | "holiday"; reason?: string | null }) =>
    send<{ item_key: string }>("/v2/admin/calendar/cancel", "POST", body),
  restore: (key: string, allow_overlap = false) => send<{ item_key: string }>("/v2/admin/calendar/restore", "POST", { key, allow_overlap }),
  complete: (key: string, done: boolean) => send<{ item_key: string }>("/v2/admin/calendar/complete", "POST", { key, done }),
  open: (key: string) => send<{ item_key: string; event_id: number; lesson_id: number }>("/v2/admin/calendar/open", "POST", { key }),
};

/* ---------------------------------------------------------------- 과제 관리 */

export type AssignmentPatch = {
  title?: string;
  description?: string;
  due_at?: string;
  lesson_id?: number | null;
  clear_lesson?: boolean;
  priority?: "high" | "normal" | "low";
  textbook?: { textbook_id?: number | null; unit?: string | null; page_from?: number | null; page_to?: number | null; problems?: string | null; clear?: boolean };
};
export type BulkAction = "hide" | "unhide" | "cancel" | "restore" | "delete" | "undelete" | "due";

export const assignManage = {
  proxySubmit: (id: number, files: File[], submittedAt: string, purpose: "result" | "note" = "result") => {
    const form = new FormData();
    files.forEach((file) => form.append("files", file));
    form.append("submitted_at", submittedAt);
    form.append("purpose", purpose);
    return send<{ assignment_id: number; files_added: number }>(`/v2/admin/assignments/${id}/proxy-submissions`, "POST", form);
  },
  edit: (id: number, body: AssignmentPatch) => send<Assignment>(`/v2/admin/assignments/${id}`, "PATCH", body),
  duplicate: (id: number, body: { student_ids?: number[]; due_at?: string | null; with_materials?: boolean }) =>
    send<Assignment[]>(`/v2/admin/assignments/${id}/duplicate`, "POST", body),
  bulk: (ids: number[], action: BulkAction, extra: { due_at?: string; reason?: string } = {}) =>
    send<{ changed: Assignment[]; kept_records: number; message: string }>("/v2/admin/assignments/bulk", "POST", { ids, action, ...extra }),
  impact: (id: number) => send<{ id: number; title: string; has_records: boolean; submissions: number; status: string }>(`/v2/admin/assignments/${id}/impact`, "GET"),
  teacherComplete: (id: number) => send<Assignment>(`/v2/admin/assignments/${id}/teacher-completion`, "POST"),
  undoTeacherComplete: (id: number) => send<Assignment>(`/v2/admin/assignments/${id}/teacher-completion`, "DELETE"),
};

/* ---------------------------------------------------------------- 과제 AI 일괄 등록 */

export type AssignRow = {
  key: string;
  include: boolean;
  kind: "basic" | "FIX" | "PATCH" | "mock";
  title: string;
  textbook_name: string | null;
  textbook_id: number | null;
  textbook_match: "exact" | "fuzzy" | "manual" | null;
  unit: string | null;
  page_from: number | null;
  page_to: number | null;
  problems: string | null;
  instructions: string | null;
  priority: "high" | "low" | null;
  due_at: string | null;
  due_text: string | null;
  fix_no: number | null;
  fix_existing_id: number | null;
  mock_name: string | null;
  mock_exam_id: number | null;
  duplicate_of: { id: number; title: string } | null;
  warnings: string[];
  source: string;
  touched: boolean;
  files: number[];
  related: { id: number; title: string; due_at: string | null } | null;
  line: string | null;
};
export type AssignDraft = {
  id: number;
  student_id: number;
  status: "draft" | "analyzing" | "ready" | "failed" | "done";
  stages: ImportStage[];
  items: AssignRow[];
  notes: string[];
  error: string | null;
  files: { id: number; file_name: string; content_type: string; size: number }[];
  source_text: string | null;
  created_ids: number[];
  ai_enabled: boolean;
  usage: { runs: number; cached: number; input_tokens: number; output_tokens: number; cost_usd: number; latency_ms: number };
  textbooks: { id: number; label: string; role: string | null }[];
  exams: { id: number; label: string }[];
  fix_next: { FIX: number; PATCH: number };
  next_lesson_at: string | null;
};

export const assignImport = {
  create: (studentId: number, text: string, files: File[], useAi = true) => {
    const form = new FormData();
    form.append("student_id", String(studentId));
    if (text.trim()) form.append("text", text);
    form.append("use_ai", String(useAi));
    files.forEach((f) => form.append("files", f));
    return send<AssignDraft>("/v2/admin/assignment-imports", "POST", form);
  },
  get: (id: number) => send<AssignDraft>(`/v2/admin/assignment-imports/${id}`, "GET"),
  save: (id: number, items: AssignRow[]) => send<AssignDraft>(`/v2/admin/assignment-imports/${id}`, "PUT", { items }),
  analyze: (id: number, force = false) => send<AssignDraft>(`/v2/admin/assignment-imports/${id}/analyze`, "POST", { force }),
  commit: (id: number, body: { items: AssignRow[]; common_due_at?: string | null; lesson_id?: number | null }) =>
    send<{ created: Assignment[]; message: string }>(`/v2/admin/assignment-imports/${id}/commit`, "POST", body),
  fileUrl: (id: number, fileId: number) => `${API_BASE_URL}/v2/admin/assignment-imports/${id}/files/${fileId}`,
  /** 모의고사 줄에 시험지가 없을 때: 그 줄의 PDF로 시험지 가져오기를 바로 시작 */
  mockFromRow: (id: number, key: string, fileId?: number | null) =>
    send<{ mock_import_id: number }>(`/v2/admin/assignment-imports/${id}/mock-import`, "POST", { key, file_id: fileId ?? null }),
};

/* ---------------------------------------------------------------- 2.1: 수업 마무리 (리포트 + 숙제) */

export type WrapReport = {
  topics: string;
  good: string;
  fix: string;
  next_prep: string;
  understanding: number | null;
  wrong_items: string[];
  private_memo: string;
  sources: Record<string, string>;
};
export type Wrapup = {
  lesson: { id: number; student_id: number; student_name: string; grade: string; date: string; starts_at: string; ends_at: string; subject: string; title: string; session_no: number | null };
  prev: { id: number; date: string; title: string; topics: string | null; next_prep: string | null; fix: string | null } | null;
  homework: { id: number; title: string; due_at: string | null; status: string; from_last_lesson: boolean; this_lesson: boolean }[];
  next_lesson_at: string | null;
  raw_text: string;
  report: WrapReport;
  notes: string[];
  status: "draft" | "analyzed" | "saved" | "published";
  published: boolean;
  draft: AssignDraft | null;
  ai_enabled: boolean;
  updated_at: string | null;
};

export const wrapup = {
  get: (lessonId: number) => send<Wrapup>(`/v2/admin/lessons/${lessonId}/wrapup`, "GET"),
  save: (lessonId: number, body: { raw_text?: string; report?: WrapReport }) => send<Wrapup>(`/v2/admin/lessons/${lessonId}/wrapup`, "PUT", body),
  addFiles: (lessonId: number, files: File[]) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    return send<Wrapup>(`/v2/admin/lessons/${lessonId}/wrapup/files`, "POST", form);
  },
  removeFile: (lessonId: number, fileId: number) => send<Wrapup>(`/v2/admin/lessons/${lessonId}/wrapup/files/${fileId}`, "DELETE"),
  analyze: (lessonId: number, rawText: string, useAi = true) => send<Wrapup>(`/v2/admin/lessons/${lessonId}/wrapup/analyze`, "POST", { raw_text: rawText, use_ai: useAi }),
  refine: (lessonId: number, instruction: string, report: WrapReport) =>
    send<{ report: WrapReport; message: string; publish: boolean | null; due_at: string | null }>(`/v2/admin/lessons/${lessonId}/wrapup/refine`, "POST", { instruction, report }),
  publish: (lessonId: number, body: { report: WrapReport; publish: boolean; items: AssignRow[]; common_due_at: string | null; link_ids: number[] }) =>
    send<{ message: string; created_ids: number[]; linked_ids: number[]; published: boolean }>(`/v2/admin/lessons/${lessonId}/wrapup/publish`, "POST", body),
};

/* ---------------------------------------------------------------- 2.1: 말로 하는 과제 등록·수정 */

export type AssistAction = "due" | "set_dues" | "cancel" | "restore" | "delete" | "undelete" | "hide" | "unhide" | "priority" | "set_priorities" | "duplicate" | "repeat" | "replace_files";
export type PlanItem = {
  id: number;
  student_id: number;
  student_name: string;
  title: string;
  due_at: string | null;
  status: string;
  priority: string | null;
  hidden: boolean;
  cancelled: boolean;
  selected: boolean;
  after: string | null;
};
export type AssistPlan = { action: AssistAction; label: string; summary: string; items: PlanItem[]; params: Record<string, unknown>; warnings: string[] };
export type AssistOut = {
  mode: "register" | "edit" | "route" | "need_student";
  message: string;
  text: string;
  draft: AssignDraft | null;
  plan: AssistPlan | null;
  route: { intent: string; label: string; href: string; student_id: number | null } | null;
  candidates: { id: number; name: string }[];
};
export type AssistExec = { action: AssistAction; ids: number[]; params?: Record<string, unknown> };
export type AssistExecOut = { message: string; changed_ids: number[]; created_ids: number[]; undo: AssistExec | null };

const LAST_KEY = "aimon.lastHomework";
/** Homework made or touched last, so "방금 올린 …" means these. Per browser tab, may be empty. */
export const lastHomework = {
  get: (): number[] => {
    try {
      return JSON.parse(window.sessionStorage.getItem(LAST_KEY) || "[]");
    } catch {
      return [];
    }
  },
  set: (ids: number[]) => {
    try {
      if (ids.length) window.sessionStorage.setItem(LAST_KEY, JSON.stringify(ids.slice(0, 200)));
    } catch {
      /* storage off: "방금" falls back to the newest homework */
    }
  },
};

export const assist = {
  send: (fields: { text: string; studentId?: number | null; files?: File[]; useAi?: boolean }) => {
    const form = new FormData();
    form.append("text", fields.text);
    if (fields.studentId) form.append("student_id", String(fields.studentId));
    const last = lastHomework.get();
    if (last.length) form.append("last_ids", last.join(","));
    form.append("use_ai", String(fields.useAi ?? true));
    (fields.files ?? []).forEach((f) => form.append("files", f));
    return send<AssistOut>("/v2/admin/assist", "POST", form);
  },
  execute: (body: AssistExec) => send<AssistExecOut>("/v2/admin/assist/execute", "POST", body),
};

// ---------------------------------------------------------------- 2.2 CLASS (수업 모드)
// The CLASS tab itself talks only to /v2/class/* through lib/class/api.ts. These are the two doors
// from the existing screens: "수업 시작" (teacher) and the student's own published 판서 (성장기록).

export type ClassStart = { session_id: number; lesson_id: number; resumed: boolean };

export const classMode = {
  start: (body: { lesson_id?: number; calendar_key?: string; student_id?: number }) =>
    send<ClassStart>("/v2/admin/class-sessions", "POST", body),
};

export type ClassBoardVersion = {
  id: number;
  board_id: number;
  title: string;
  version_no: number;
  page_count: number;
  published_at: string;
  unpublished_at: string | null;
  replaced: boolean;
  lesson_date: string | null;
};

export type ClassBoardLesson = { lesson_id: number | null; date: string | null; title: string; versions: ClassBoardVersion[] };

export type ClassBoardSnapshot = {
  version: ClassBoardVersion;
  snapshot: { layout: Record<string, unknown>[]; pages: Record<string, { v?: number; items: unknown[] }> };
  has_base: boolean;
  base_content_type: string | null;
};

export const classBoards = {
  list: (studentId: number, lessonId?: number) =>
    send<ClassBoardLesson[]>(`/v2/students/${studentId}/class-boards${lessonId ? `?lesson_id=${lessonId}` : ""}`, "GET"),
  get: (studentId: number, versionId: number) => send<ClassBoardSnapshot>(`/v2/students/${studentId}/class-boards/${versionId}`, "GET"),
  baseUrl: (studentId: number, versionId: number) => `${API_BASE_URL}/v2/students/${studentId}/class-boards/${versionId}/base`,
};

// ---------------------------------------------------------------- 2.3.1 관리자: 수업 자료 (판서 관리)

export type AdminBoardState = "unpublished" | "published" | "changed";

export type AdminBoardItem = {
  board_id: number;
  title: string;
  page_count: number;
  has_base: boolean;
  state: AdminBoardState;
  written_here: boolean;
  continued_later: boolean;
  live_version: ClassBoardVersion | null;
  cancelled_version: ClassBoardVersion | null;
  versions: ClassBoardVersion[];
};

export type AdminBoardLesson = {
  session_id: number;
  session_status: "live" | "ended" | "wrapped" | string;
  lesson_id: number | null;
  lesson_title: string | null;
  date: string;
  items: AdminBoardItem[];
};

export type AdminBoardPreview = {
  board_id: number;
  student_id: number;
  title: string;
  version: ClassBoardVersion | null;
  snapshot: ClassBoardSnapshot["snapshot"];
  has_base: boolean;
  base_content_type: string | null;
};

export type PendingBoards = { total: number; students: { student_id: number; student_name: string; count: number; oldest_date: string }[] };

export const adminBoards = {
  list: (studentId: number, lessonId?: number | null) =>
    send<AdminBoardLesson[]>(`/v2/admin/students/${studentId}/class-boards${lessonId ? `?lesson_id=${lessonId}` : ""}`, "GET"),
  pending: () => send<PendingBoards>("/v2/admin/class-boards/pending", "GET"),
  preview: (boardId: number, versionId?: number | null) =>
    send<AdminBoardPreview>(`/v2/admin/class-boards/${boardId}/preview${versionId ? `?version_id=${versionId}` : ""}`, "GET"),
  baseUrl: (boardId: number, versionId?: number | null) =>
    `${API_BASE_URL}/v2/admin/class-boards/${boardId}/base${versionId ? `?version_id=${versionId}` : ""}`,
  publish: (items: { session_id: number; board_id: number; title?: string }[]) =>
    send<{ message: string; version_ids: number[] }>("/v2/admin/class-boards/publish", "POST", { items }),
  unpublish: (versionId: number) => send<ClassBoardVersion>(`/v2/admin/class-board-versions/${versionId}/unpublish`, "POST"),
  republish: (versionId: number) => send<ClassBoardVersion>(`/v2/admin/class-board-versions/${versionId}/republish`, "POST"),
};
