// All calls go to the same-origin /api proxy (next.config rewrites) so the httpOnly session cookie works.

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api${path}`, {
    ...init,
    credentials: "include",
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
    cache: "no-store",
  });
  const text = await r.text();
  const body = text ? JSON.parse(text) : {};
  if (!r.ok) {
    const e = body?.error;
    throw new ApiError(r.status, e?.code || String(r.status), e?.message || body?.detail || "요청이 실패했어요.");
  }
  return body as T;
}

export const get = <T,>(path: string) => req<T>(path);
export const post = <T,>(path: string, body?: unknown) => req<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) });

export type ToolOut<O = any> = {
  tool: string;
  output: O;
  summary: string;
  risk: "read" | "reversible" | "irreversible";
  run_id: string | null;
  undoable: boolean;
  events: { event: string; payload: any }[];
};

export async function tool<O = any>(ws: string, name: string, input: object = {}, opts: { approved?: boolean; preview?: boolean } = {}) {
  const r = await post<{ results: ToolOut<O>[] }>(`/w/${ws}/tools/${name}`, { input, ...opts });
  return r.results[0];
}

export async function batch(ws: string, calls: { tool: string; input: object }[], opts: { approved?: boolean; preview?: boolean; note?: string } = {}) {
  return post<{ preview: boolean; needs_approval?: boolean; results: ToolOut[] }>(`/w/${ws}/batch`, { calls, ...opts });
}

export const undo = (ws: string, runId: string) => post<ToolOut>(`/w/${ws}/runs/${runId}/undo`);

export async function upload(ws: string, file: File, audience: "staff" | "members" = "staff") {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("audience", audience);
  const r = await fetch(`/api/w/${ws}/files`, { method: "POST", body: fd, credentials: "include" });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, String(r.status), body?.error?.message || body?.detail || "파일을 올리지 못했어요.");
  return body as { id: string; name: string; mime: string; size: number };
}

export const fileUrl = (ws: string, id: string) => `/api/w/${ws}/files/${id}`;
