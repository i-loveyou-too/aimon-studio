/**
 * AIMON 2.2 CLASS — the only API the CLASS tab may call.
 *
 * Every path is /v2/class/{sessionId}/... and the server decides which student that is. Nothing here can
 * list students, read the admin calendar, notes, fees or private memos (ESLint forbids importing lib/v2/api
 * from app/v2/class and components/class, so nothing slips in by accident).
 */

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://127.0.0.1:8000";

export type ClassError = Error & { status?: number; data?: Record<string, unknown>; offline?: boolean };

async function send<T>(path: string, method: string, body?: unknown, opts: { keepalive?: boolean } = {}): Promise<T> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method,
      credentials: "include",
      headers: isForm || body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      cache: "no-store",
      keepalive: opts.keepalive,
    });
  } catch {
    const err = new Error("인터넷 연결이 끊겼어요. 필기는 이 기기에 남아 있고, 연결되면 저장돼요.") as ClassError;
    err.offline = true;
    throw err;
  }
  if (!res.ok) {
    let message =
      res.status === 401 || res.status === 403
        ? "로그인이 풀렸어요. 관리자 화면에서 다시 로그인한 뒤 이 탭을 새로고침해 주세요."
        : res.status >= 500
          ? `서버 오류가 났어요 (${res.status}). 필기는 이 기기에 남아 있어요.`
          : `처리하지 못했어요 (${res.status}).`;
    let data: Record<string, unknown> | undefined;
    try {
      const j = (await res.json()) as { detail?: unknown };
      if (typeof j.detail === "string") message = j.detail;
      else if (j.detail && typeof j.detail === "object" && !Array.isArray(j.detail)) {
        data = j.detail as Record<string, unknown>;
        if (typeof data.message === "string") message = data.message;
      }
    } catch {
      /* keep status message */
    }
    const err = new Error(message) as ClassError;
    err.status = res.status;
    err.data = data;
    err.offline = res.status === 502 || res.status === 503 || res.status === 504;
    throw err;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export type MaterialStatus = "planned" | "in_progress" | "done" | "unresolved";
export type SourceKind = "submission" | "assignment_material" | "mock_file" | "class_file" | "board";

export type Material = {
  id: number;
  source_kind: SourceKind;
  source_id: number;
  board_id: number | null;
  title: string;
  group: string;
  content_type: string;
  position: number;
  status: MaterialStatus;
  carried: boolean;
  has_ink: boolean;
  has_base: boolean;
};

export type LastState = { material_id?: number; board_id?: number; page_key?: string; zoom?: number; scroll_ratio?: number; fit?: boolean };

export type Session = {
  id: number;
  status: "live" | "ended" | "wrapped";
  student_name: string;
  lesson: { id: number; title: string; subject: string; date: string; starts_at: string | null; ends_at: string | null } | null;
  started_at: string;
  ended_at: string | null;
  paused_seconds: number;
  paused_at: string | null;
  server_now: string;
  last_state: LastState;
  materials: Material[];
  open_unresolved: number;
};

export type Candidate = {
  source_kind: SourceKind;
  source_id: number;
  title: string;
  subtitle: string;
  group: "homework" | "mock" | "fixpatch" | "reference" | "previous" | "board" | "upload";
  content_type: string;
  size: number;
  created_at: string | null;
  picked: boolean;
  assignment_id?: number | null;
  exam_id?: number | null;
  attempt_id?: number | null;
  submitted_by?: "student" | "teacher" | null;
  review_state?: "waiting" | "checked" | null;
};

export type Bg = "plain" | "grid" | "lines";
export type LayoutItem = { key: string; src: "base" | "blank" | "space"; n?: number; size?: string; bg?: Bg; h?: number; w?: number; hidden?: boolean };

export type InkItem =
  | { id: string; t: "pen" | "hl"; c: string; w: number; pts: number[] }
  | { id: string; t: "line" | "arrow"; c: string; w: number; a: [number, number]; b: [number, number] }
  | { id: string; t: "rect" | "circle" | "triangle"; c: string; w: number; box: [number, number, number, number] }
  | { id: string; t: "text"; c: string; size: number; at: [number, number]; text: string }
  | { id: string; t: "sticker"; c: string; size: number; at: [number, number]; text: string; motif: string; rot: number };

export type Ink = { v?: number; items: InkItem[]; deleted?: string[] };

export type Board = {
  id: number;
  title: string;
  base_file_id: number | null;
  base_content_type: string | null;
  layout: LayoutItem[];
  rev: number;
  pages: { key: string; ink: Ink; rev: number }[];
  published_versions: number;
};

export type Unresolved = {
  id: number;
  board_id: number;
  board_title: string;
  page_key: string;
  page_label: string;
  question_no: string | null;
  memo: string | null;
  view: { zoom?: number; scroll_ratio?: number };
  resolved: boolean;
  resolved_at: string | null;
  opened_this_session: boolean;
  created_at: string;
};

export type Report = { topics: string; good: string; fix: string; next_prep: string; understanding: number | null };

export type Version = {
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

export type Wrapup = {
  session: Session;
  duration_minutes: number;
  materials_done: string[];
  materials_in_progress: string[];
  unresolved_open: Unresolved[];
  resolved_this_session: Unresolved[];
  boards: {
    board_id: number;
    title: string;
    page_count: number;
    written_this_session: boolean;
    published_versions: number;
    latest_version_id: number | null;
    changed_since_publish: boolean;
  }[];
  versions: Version[];
  report: Report;
  report_published: boolean;
};

export function classApi(sid: number) {
  const base = `/v2/class/${sid}`;
  return {
    session: () => send<Session>(base, "GET"),
    pause: () => send<Session>(`${base}/pause`, "POST"),
    resume: () => send<Session>(`${base}/resume`, "POST"),
    end: () => send<Session>(`${base}/end`, "POST"),
    saveState: (state: LastState) => send<void>(`${base}/state`, "PUT", { state }),
    candidates: () => send<Candidate[]>(`${base}/candidates`, "GET"),
    submissionAssignments: () => send<{ id: number; title: string; kind: "homework" | "mock" | "fixpatch" }[]>(`${base}/submission-assignments`, "GET"),
    proxySubmit: (files: File[], details: { assignmentId?: number; title?: string; series?: "FIX" | "PATCH"; submittedAt: string; purpose: "result" | "note" }) => {
      const form = new FormData();
      files.forEach((file) => form.append("files", file));
      if (details.assignmentId) form.append("assignment_id", String(details.assignmentId));
      if (details.title) form.append("title", details.title);
      if (details.series) form.append("series", details.series);
      form.append("submitted_at", details.submittedAt);
      form.append("purpose", details.purpose);
      return send<{ assignment_id: number; files_added: number; submitted_by: string }>(`${base}/proxy-submissions`, "POST", form);
    },
    setMaterials: (items: { source_kind: SourceKind; source_id: number; title?: string }[]) =>
      send<Session>(`${base}/materials`, "PUT", { items }),
    patchMaterial: (id: number, body: { status?: MaterialStatus; title?: string }) => send<Material>(`${base}/materials/${id}`, "PATCH", body),
    upload: (files: File[], origin: "upload" | "images_pdf" = "upload", title?: string) => {
      const form = new FormData();
      files.forEach((f) => form.append("files", f));
      form.append("origin", origin);
      if (title) form.append("title", title);
      return send<Session>(`${base}/files`, "POST", form);
    },
    sourceUrl: (kind: SourceKind, id: number, download = false) => `${API_BASE_URL}${base}/source/${kind}/${id}${download ? "?download=true" : ""}`,
    openBoard: (body: { material_id?: number; blank?: boolean; title?: string; page_count?: number; bg?: Bg }) =>
      send<Board>(`${base}/boards`, "POST", body),
    board: (id: number) => send<Board>(`${base}/boards/${id}`, "GET"),
    saveLayout: (id: number, baseRev: number, layout: LayoutItem[], title?: string) =>
      send<Board>(`${base}/boards/${id}/layout`, "PUT", { base_rev: baseRev, layout, title }),
    savePage: (id: number, key: string, baseRev: number, ink: Ink, clientId: string, keepalive = false) =>
      send<{ key: string; rev: number; ink: Ink; merged: boolean }>(
        `${base}/boards/${id}/pages/${encodeURIComponent(key)}`,
        "PUT",
        { base_rev: baseRev, ink, client_id: clientId },
        { keepalive },
      ),
    unresolved: (includeResolved = false) => send<Unresolved[]>(`${base}/unresolved${includeResolved ? "?include_resolved=true" : ""}`, "GET"),
    addUnresolved: (body: { board_id: number; page_key: string; question_no?: string; memo?: string; view?: Record<string, unknown> }) =>
      send<Unresolved>(`${base}/unresolved`, "POST", body),
    patchUnresolved: (id: number, body: { resolved?: boolean; memo?: string; question_no?: string }) =>
      send<Unresolved>(`${base}/unresolved/${id}`, "PATCH", body),
    wrapup: () => send<Wrapup>(`${base}/wrapup`, "GET"),
    saveWrapup: (r: Report) => send<Wrapup>(`${base}/wrapup`, "PUT", r),
    publish: (body: { report?: Report | null; publish_report: boolean; boards: { board_id: number; title?: string }[] }) =>
      send<{ message: string; version_ids: number[]; report_published: boolean }>(`${base}/publish`, "POST", body),
    unpublish: (vid: number) => send<Version>(`${base}/versions/${vid}/unpublish`, "POST"),
    republish: (vid: number) => send<Version>(`${base}/versions/${vid}/republish`, "POST"),
  };
}

export type ClassApi = ReturnType<typeof classApi>;

/** Bytes of a file the CLASS tab may open (cookie session). */
export async function fetchBytes(url: string): Promise<{ bytes: ArrayBuffer; type: string }> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "include", cache: "force-cache" });
  } catch {
    throw new Error("파일을 받지 못했어요. 인터넷 연결을 확인해 주세요.");
  }
  if (!res.ok) throw new Error(res.status === 404 ? "파일을 찾을 수 없어요." : `파일을 받지 못했어요 (${res.status}).`);
  return { bytes: await res.arrayBuffer(), type: res.headers.get("content-type") || "application/octet-stream" };
}
