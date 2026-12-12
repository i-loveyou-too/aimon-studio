/**
 * 저장 엔진. 획 하나가 끝나면: (1) 이 기기에 바로 저장 → (2) 잠깐 모았다가 서버에 페이지째 저장.
 * 서버 저장은 같은 내용을 여러 번 보내도 결과가 같아서(멱등) 실패하면 그냥 다시 보내요.
 * 끊기면 1→2→4…30초 간격으로 다시, 연결이 돌아오거나 탭으로 돌아오면 바로 다시.
 */
import type { ClassApi, ClassError, Ink, InkItem, LayoutItem } from "./api";
import { clientId, getBoardPages, getLayout, pageId, putLayout, putPage, type PageRow } from "./store";

export type SaveState = "saved" | "saving" | "offline" | "error";

type Entry = {
  boardId: number;
  key: string;
  ink: Ink;
  rev: number;
  dirty: boolean;
  deleted: Set<string>;
  seq: number;
  inflight: boolean;
};

type LayoutEntry = { boardId: number; layout: LayoutItem[]; rev: number; dirty: boolean; seq: number; inflight: boolean; title?: string };

export type SyncListener = {
  onStatus?: (s: SaveState, pending: number, message?: string) => void;
  onRemoteInk?: (boardId: number, key: string, ink: Ink) => void;
  onRemoteLayout?: (boardId: number, layout: LayoutItem[], rev: number) => void;
  onRev?: (boardId: number, layoutRev: number) => void;
};

function union(server: InkItem[], local: InkItem[], deleted: Set<string>): InkItem[] {
  const m = new Map<string, InkItem>();
  for (const it of server) if (!deleted.has(it.id)) m.set(it.id, it);
  for (const it of local) m.set(it.id, it);
  return Array.from(m.values());
}

export class SyncEngine {
  private pages = new Map<string, Entry>();
  private layouts = new Map<number, LayoutEntry>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoff = 0;
  private status: SaveState = "saved";
  private message = "";
  private listeners = new Set<SyncListener>();
  private readonly cid = clientId();
  private stopped = false;
  // IndexedDB writes are coalesced per page and taken off the pen path: copying a whole page of ink into
  // IndexedDB on every stroke blocked the main thread right when the next stroke started.
  private idbPending = new Map<string, PageRow>();
  private idbTimer: ReturnType<typeof setTimeout> | null = null;
  // a save is sent at the latest this long after the first unsaved stroke, even during non-stop writing
  private firstDirtyAt = 0;
  private static readonly IDB_DELAY_MS = 120;
  private static readonly SAVE_DEBOUNCE_MS = 700;
  private static readonly SAVE_MAX_WAIT_MS = 3000;

  constructor(private api: ClassApi) {
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.kick);
      window.addEventListener("focus", this.kick);
      document.addEventListener("visibilitychange", this.onVisibility);
      window.addEventListener("pagehide", this.lastChance);
    }
  }

  dispose() {
    this.stopped = true;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.kick);
      window.removeEventListener("focus", this.kick);
      document.removeEventListener("visibilitychange", this.onVisibility);
      window.removeEventListener("pagehide", this.lastChance);
    }
    if (this.timer) clearTimeout(this.timer);
    this.flushIdb();
  }

  listen(l: SyncListener): () => void {
    this.listeners.add(l);
    l.onStatus?.(this.status, this.pending(), this.message);
    return () => this.listeners.delete(l);
  }

  pending(): number {
    let n = 0;
    this.pages.forEach((e) => (n += e.dirty ? 1 : 0));
    this.layouts.forEach((e) => (n += e.dirty ? 1 : 0));
    return n;
  }

  private queueIdb(row: PageRow) {
    this.idbPending.set(row.id, row);
    if (this.idbTimer == null) this.idbTimer = setTimeout(this.flushIdb, SyncEngine.IDB_DELAY_MS);
  }

  /** Write the latest state of every changed page to this device (also called when the tab hides). */
  private flushIdb = () => {
    if (this.idbTimer != null) clearTimeout(this.idbTimer);
    this.idbTimer = null;
    const rows = Array.from(this.idbPending.values());
    this.idbPending.clear();
    rows.forEach((r) => void putPage(r));
  };

  private emit(s: SaveState, message = "") {
    if (s === this.status && message === this.message && s !== "saved") return;
    this.status = s;
    this.message = message;
    const n = this.pending();
    this.listeners.forEach((l) => l.onStatus?.(s, n, message));
  }

  private kick = () => {
    this.backoff = 0;
    this.schedule(50);
  };

  private onVisibility = () => {
    if (document.visibilityState === "visible") this.kick();
    else this.lastChance();
  };

  /** 탭이 닫히거나 숨겨질 때: 작은 페이지는 keepalive로 한 번 더 (로컬에는 이미 있어요). */
  private lastChance = () => {
    this.flushIdb();
    this.pages.forEach((e) => {
      if (!e.dirty || e.inflight) return;
      const body = JSON.stringify(e.ink);
      if (body.length > 60_000) return;
      this.api.savePage(e.boardId, e.key, e.rev, { ...e.ink, deleted: Array.from(e.deleted) }, this.cid, true).catch(() => undefined);
    });
  };

  /**
   * Load what the server has, then lay this device's unsaved work on top. Returns the merged ink per page.
   * Anything that only this device had is queued to upload right away.
   */
  async hydrate(boardId: number, server: { key: string; ink: Ink; rev: number }[], layout: LayoutItem[], layoutRev: number) {
    const local = await getBoardPages(boardId);
    const byKey = new Map(local.map((r) => [r.key, r]));
    const out = new Map<string, Ink>();
    for (const p of server) {
      const r = byKey.get(p.key);
      const e: Entry = { boardId, key: p.key, ink: p.ink, rev: p.rev, dirty: false, deleted: new Set(), seq: 0, inflight: false };
      if (r?.dirty) {
        const del = new Set(r.deleted);
        e.ink = { v: 1, items: union(p.ink.items, r.ink.items, del) };
        e.deleted = del;
        e.dirty = true;
      }
      this.pages.set(pageId(boardId, p.key), e);
      out.set(p.key, e.ink);
    }
    for (const r of local) {
      if (!r.dirty || out.has(r.key)) continue;
      const e: Entry = { boardId, key: r.key, ink: r.ink, rev: r.baseRev, dirty: true, deleted: new Set(r.deleted), seq: 0, inflight: false };
      this.pages.set(pageId(boardId, r.key), e);
      out.set(r.key, r.ink);
    }
    let finalLayout = layout;
    const lr = await getLayout(boardId);
    if (lr?.dirty && lr.baseRev === layoutRev) {
      finalLayout = lr.layout;
      this.layouts.set(boardId, { boardId, layout: lr.layout, rev: layoutRev, dirty: true, seq: 0, inflight: false, title: lr.title });
    } else {
      this.layouts.set(boardId, { boardId, layout, rev: layoutRev, dirty: false, seq: 0, inflight: false });
    }
    if (this.pending()) this.schedule(200);
    return { inks: out, layout: finalLayout, restored: local.filter((r) => r.dirty).length + (lr?.dirty ? 1 : 0) };
  }

  /**
   * A page changed on this device. Returns immediately: the stroke is already on screen; this device copy
   * follows within ~0.1 s and the server save runs in the background (never blocks the next stroke).
   */
  async change(boardId: number, key: string, ink: Ink, removedIds: string[] = []) {
    const id = pageId(boardId, key);
    let e = this.pages.get(id);
    if (!e) {
      e = { boardId, key, ink, rev: 0, dirty: true, deleted: new Set(), seq: 0, inflight: false };
      this.pages.set(id, e);
    }
    e.ink = { v: 1, items: ink.items };
    removedIds.forEach((x) => e!.deleted.add(x));
    e.dirty = true;
    e.seq += 1;
    this.queueIdb({ id, boardId, key, ink: e.ink, baseRev: e.rev, dirty: true, deleted: Array.from(e.deleted), updatedAt: Date.now() });
    if (this.status !== "offline") this.emit("saving");
    this.scheduleSave();
  }

  private scheduleSave() {
    const now = Date.now();
    if (!this.firstDirtyAt) this.firstDirtyAt = now;
    const waited = now - this.firstDirtyAt;
    this.schedule(Math.max(0, Math.min(SyncEngine.SAVE_DEBOUNCE_MS, SyncEngine.SAVE_MAX_WAIT_MS - waited)));
  }

  async changeLayout(boardId: number, layout: LayoutItem[], title?: string) {
    let e = this.layouts.get(boardId);
    if (!e) {
      e = { boardId, layout, rev: 1, dirty: true, seq: 0, inflight: false };
      this.layouts.set(boardId, e);
    }
    e.layout = layout;
    if (title) e.title = title;
    e.dirty = true;
    e.seq += 1;
    await putLayout({ id: String(boardId), boardId, layout, baseRev: e.rev, dirty: true, title: e.title, updatedAt: Date.now() });
    if (this.status !== "offline") this.emit("saving");
    this.schedule(150);
  }

  layoutRev(boardId: number): number {
    return this.layouts.get(boardId)?.rev ?? 1;
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  /** ⌘S, 수업 종료 전: 지금 바로 전부 보내고 끝날 때까지 기다려요. */
  async flushNow(timeoutMs = 15_000): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    this.backoff = 0;
    while (Date.now() < until) {
      await this.flush();
      if (this.pending() === 0) return true;
      if (this.status === "offline" || this.status === "error") return false;
      await new Promise((r) => setTimeout(r, 300));
    }
    return this.pending() === 0;
  }

  private async flush() {
    this.firstDirtyAt = 0;
    const jobs: Promise<void>[] = [];
    // layout first: a new page must exist on the server before its 필기 is saved
    this.layouts.forEach((e) => {
      if (e.dirty && !e.inflight) jobs.push(this.sendLayout(e));
    });
    await Promise.all(jobs);
    const pageJobs: Promise<void>[] = [];
    this.pages.forEach((e) => {
      if (e.dirty && !e.inflight && !this.layouts.get(e.boardId)?.dirty) pageJobs.push(this.sendPage(e));
    });
    await Promise.all(pageJobs);
    if (this.pending() === 0 && this.status !== "error") {
      this.backoff = 0;
      this.emit("saved");
    } else if (this.pending() > 0 && this.status !== "offline" && this.status !== "error") {
      this.schedule(400);
    }
  }

  private retry(err: ClassError) {
    if (err.offline) {
      this.backoff = Math.min(30_000, this.backoff ? this.backoff * 2 : 1000);
      this.emit("offline", err.message);
      this.schedule(this.backoff);
    } else {
      this.backoff = Math.min(30_000, this.backoff ? this.backoff * 2 : 2000);
      this.emit("error", err.message);
      if (err.status !== 409 && err.status !== 401 && err.status !== 403) this.schedule(this.backoff);
    }
  }

  private async sendLayout(e: LayoutEntry) {
    e.inflight = true;
    const seq = e.seq;
    try {
      const b = await this.api.saveLayout(e.boardId, e.rev, e.layout, e.title);
      e.rev = b.rev;
      if (seq === e.seq) {
        e.dirty = false;
        e.layout = b.layout;
      }
      await putLayout({ id: String(e.boardId), boardId: e.boardId, layout: e.layout, baseRev: e.rev, dirty: e.dirty, title: e.title, updatedAt: Date.now() });
      this.listeners.forEach((l) => l.onRev?.(e.boardId, e.rev));
      if (this.status === "offline" || this.status === "error") this.emit("saving");
    } catch (x) {
      const err = x as ClassError;
      if (err.status === 409 && err.data && typeof err.data.board === "object") {
        // 다른 탭이 페이지 구성을 바꿨어요: 서버 것을 받아요 (필기는 페이지별로 따로라 안 잃어요)
        const b = err.data.board as { layout: LayoutItem[]; rev: number };
        e.rev = b.rev;
        e.layout = b.layout;
        e.dirty = false;
        await putLayout({ id: String(e.boardId), boardId: e.boardId, layout: e.layout, baseRev: e.rev, dirty: false, updatedAt: Date.now() });
        this.listeners.forEach((l) => l.onRemoteLayout?.(e.boardId, b.layout, b.rev));
      } else this.retry(err);
    } finally {
      e.inflight = false;
    }
  }

  private async sendPage(e: Entry) {
    e.inflight = true;
    const seq = e.seq;
    const sent = e.ink.items;
    try {
      const r = await this.api.savePage(e.boardId, e.key, e.rev, { v: 1, items: sent, deleted: Array.from(e.deleted) }, this.cid);
      e.rev = r.rev;
      if (seq === e.seq) {
        e.dirty = false;
        e.deleted.clear();
        if (r.merged) {
          e.ink = r.ink;
          this.listeners.forEach((l) => l.onRemoteInk?.(e.boardId, e.key, r.ink));
        }
      } else if (r.merged) {
        e.ink = { v: 1, items: union(r.ink.items, e.ink.items, e.deleted) };
        this.listeners.forEach((l) => l.onRemoteInk?.(e.boardId, e.key, e.ink));
      }
      this.queueIdb({ id: pageId(e.boardId, e.key), boardId: e.boardId, key: e.key, ink: e.ink, baseRev: e.rev, dirty: e.dirty, deleted: Array.from(e.deleted), updatedAt: Date.now() });
      if (this.status === "offline" || this.status === "error") this.emit("saving");
    } catch (x) {
      const err = x as ClassError;
      if (err.status === 404) {
        e.dirty = false; // 페이지가 지워졌어요 (다른 탭에서 페이지 삭제). 로컬에도 정리.
        this.queueIdb({ id: pageId(e.boardId, e.key), boardId: e.boardId, key: e.key, ink: e.ink, baseRev: e.rev, dirty: false, deleted: [], updatedAt: Date.now() });
      } else this.retry(err);
    } finally {
      e.inflight = false;
    }
  }
}
