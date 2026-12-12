/**
 * 이 기기 임시 저장 (IndexedDB). Every stroke lands here first, before the network is even tried, so a dropped
 * connection, a refresh or a closed browser never loses 필기. Rows stay "dirty" until the server confirms them.
 * Falls back to memory when IndexedDB is unavailable (some private windows) — the save badge says so.
 */
import type { Ink, LayoutItem } from "./api";

export type PageRow = { id: string; boardId: number; key: string; ink: Ink; baseRev: number; dirty: boolean; deleted: string[]; updatedAt: number };
export type LayoutRow = { id: string; boardId: number; layout: LayoutItem[]; baseRev: number; dirty: boolean; title?: string; updatedAt: number };

const DB_NAME = "aimon-class";
const VERSION = 1;
let dbp: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, unknown>();

export let persistent = true;

function open(): Promise<IDBDatabase | null> {
  if (dbp) return dbp;
  dbp = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") throw new Error("no idb");
      const req = indexedDB.open(DB_NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("pages")) db.createObjectStore("pages", { keyPath: "id" }).createIndex("board", "boardId");
        if (!db.objectStoreNames.contains("layouts")) db.createObjectStore("layouts", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        persistent = false;
        resolve(null);
      };
    } catch {
      persistent = false;
      resolve(null);
    }
  });
  return dbp;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const t = db.transaction(store, mode);
          const r = fn(t.objectStore(store));
          t.oncomplete = () => resolve(r.result);
          t.onerror = () => resolve(undefined);
          t.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

export const pageId = (boardId: number, key: string) => `${boardId}:${key}`;

export async function putPage(row: PageRow): Promise<void> {
  memory.set(`p:${row.id}`, row);
  await tx("pages", "readwrite", (s) => s.put(row));
}

export async function getBoardPages(boardId: number): Promise<PageRow[]> {
  const rows = await tx<PageRow[]>("pages", "readonly", (s) => s.index("board").getAll(boardId) as IDBRequest<PageRow[]>);
  if (rows) return rows;
  return Array.from(memory.entries()).filter(([k, v]) => k.startsWith("p:") && (v as PageRow).boardId === boardId).map(([, v]) => v as PageRow);
}

export async function putLayout(row: LayoutRow): Promise<void> {
  memory.set(`l:${row.id}`, row);
  await tx("layouts", "readwrite", (s) => s.put(row));
}

export async function getLayout(boardId: number): Promise<LayoutRow | undefined> {
  const r = await tx<LayoutRow>("layouts", "readonly", (s) => s.get(String(boardId)) as IDBRequest<LayoutRow>);
  return r ?? (memory.get(`l:${boardId}`) as LayoutRow | undefined);
}

export async function allDirty(): Promise<{ pages: PageRow[]; layouts: LayoutRow[] }> {
  const pages = (await tx<PageRow[]>("pages", "readonly", (s) => s.getAll() as IDBRequest<PageRow[]>)) ?? [];
  const layouts = (await tx<LayoutRow[]>("layouts", "readonly", (s) => s.getAll() as IDBRequest<LayoutRow[]>)) ?? [];
  return { pages: pages.filter((p) => p.dirty), layouts: layouts.filter((l) => l.dirty) };
}

/** Per page-load id so the server can tell "my own re-send" from "another tab wrote this page".
 * Not kept in sessionStorage on purpose: a duplicated tab would copy it and two tabs would look like one. */
let cid: string | null = null;
export function clientId(): string {
  if (!cid) cid = (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random()}`).replace(/[-.]/g, "").slice(0, 24);
  return cid;
}
