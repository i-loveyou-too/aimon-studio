"use client";

/**
 * AIMON CLASS — 화면 공유 전용 수업 탭.
 * 평상시에는 PDF와 필기 도구만. 자료 목록·페이지·미해결은 필요할 때만 펼쳐요. 저장은 알아서.
 * 이 탭은 /v2/class/{id} API만 써요 — 다른 학생, 관리자 메뉴·알림, 비공개 메모, 수업료는 불러오지도 않아요.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  classApi,
  fetchBytes,
  type Board,
  type Candidate,
  type Ink,
  type InkItem,
  type LayoutItem,
  type LastState,
  type Material,
  type Session,
  type Unresolved,
} from "@/lib/class/api";
import { emptyInk, HL_COLORS, HL_WIDTHS, newId, PEN_COLORS, PEN_WIDTHS, visibleLayout } from "@/lib/class/ink";
import { downloadBytes, exportBoardPdf, loadBase, pageCountOf, type Base } from "@/lib/class/pdf";
import { persistent } from "@/lib/class/store";
import { enterFullscreen, exitFullscreen, isFullscreen, lostByBrowser, markFullscreenRisk, onFullscreenChange } from "@/lib/class/fullscreen";
import { SyncEngine, type SaveState } from "@/lib/class/sync";
import { BoardView, type BoardViewHandle, type Commit, type Tool } from "./board-view";
import { MaterialsDrawer } from "./materials-drawer";
import { PageRail } from "./page-rail";
import { PhotoPdfDialog } from "./photo-pdf-dialog";
import { Toolbar } from "./toolbar";
import { StickerPalette } from "./sticker-palette";
import type { StickerDef } from "@/lib/class/stickers";
import { MarkDialog, UnresolvedPanel } from "./unresolved";
import { EndScreen, WrapupView } from "./wrapup";
import { HandBox } from "@/components/v2/hand";

type Active = {
  material: Material | null;
  boardId: number | null;
  title: string;
  base: Base;
  layout: LayoutItem[];
};

type Cmd = { boardId: number | null; materialId: number | null } & ({ kind: "ink"; key: string; add: InkItem[]; remove: InkItem[] } | { kind: "layout"; before: LayoutItem[]; after: LayoutItem[] });

const DEFAULT_TOOL: Tool = { kind: "pen", color: PEN_COLORS[0], width: PEN_WIDTHS[2], hlColor: HL_COLORS[0], hlWidth: HL_WIDTHS[1], textSize: 16 };
const baseCache = new Map<string, Promise<Base>>();

function loadBaseCached(url: string): Promise<Base> {
  let p = baseCache.get(url);
  if (!p) {
    p = fetchBytes(url).then(({ bytes, type }) => loadBase(bytes, type));
    p.catch(() => baseCache.delete(url));
    baseCache.set(url, p);
  }
  return p;
}

export function ClassApp({ sessionId }: { sessionId: number }) {
  const api = useMemo(() => classApi(sessionId), [sessionId]);
  const syncRef = useRef<SyncEngine | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [view, setView] = useState<"class" | "ended" | "wrapup">("class");
  const [fatal, setFatal] = useState("");
  const [notice, setNotice] = useState("");
  const [active, setActive] = useState<Active | null>(null);
  const [inks, setInks] = useState<Record<string, Ink>>({});
  const inksRef = useRef<Record<string, Ink>>({});
  const activeRef = useRef<Active | null>(null);
  const [loading, setLoading] = useState("");
  const [tool, setToolState] = useState<Tool>(DEFAULT_TOOL);
  const [zoom, setZoom] = useState(1);
  const [drawer, setDrawer] = useState(false);
  const [rail, setRail] = useState(false);
  const [unresOpen, setUnresOpen] = useState(false);
  const [unres, setUnres] = useState<Unresolved[]>([]);
  const [markFor, setMarkFor] = useState<string | null>(null);
  const [photo, setPhoto] = useState<Candidate[] | null>(null);
  const [stickerOpen, setStickerOpen] = useState(false);
  const [syncEngine, setSyncEngine] = useState<SyncEngine | null>(null);
  const [autoShape, setAutoShapeState] = useState(true);
  // 집중 모드: 헤더를 없애고 판서만 화면 가득. 지원되면 브라우저 전체 화면(Fullscreen API)도 함께.
  const [focus, setFocusState] = useState(false);
  const [barHidden, setBarHidden] = useState(false);
  const nativeFs = useRef(false);
  const patchedMaterials = useRef(new Set<number>());
  const [current, setCurrent] = useState<string | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const [stackVer, setStackVer] = useState(0);
  const [fsLost, setFsLost] = useState(false);
  const wantFs = useRef(false);
  const undo = useRef<Cmd[]>([]);
  const redo = useRef<Cmd[]>([]);
  const ensuring = useRef<Promise<number> | null>(null);
  const viewRef = useRef<BoardViewHandle | null>(null);
  const stateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restored = useRef(false);
  const positionByMaterial = useRef<Record<string, LastState>>({});
  const positionRef = useRef<{ pageKey?: string; ratio?: number; zoom: number }>({ zoom: 1 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const writable = session?.status === "live";

  activeRef.current = active;

  const setInksBoth = useCallback((next: Record<string, Ink>) => {
    inksRef.current = next;
    if (inkFlush.current) {
      clearTimeout(inkFlush.current);
      inkFlush.current = null;
    }
    inkFlushFirst.current = 0;
    setInks(next);
  }, []);

  // New strokes are already painted on the canvas at pen-up, so React only needs to catch up when the pen
  // pauses (≤0.15 s, at most every 0.6 s while writing non-stop). Re-rendering the whole CLASS screen on
  // every stroke was the main thing blocking the next stroke on iPad.
  const inkFlush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inkFlushFirst = useRef(0);
  const setInksSoon = useCallback((next: Record<string, Ink>) => {
    inksRef.current = next;
    const now = performance.now();
    if (!inkFlushFirst.current) inkFlushFirst.current = now;
    if (inkFlush.current) clearTimeout(inkFlush.current);
    const wait = Math.max(0, Math.min(150, 600 - (now - inkFlushFirst.current)));
    inkFlush.current = setTimeout(() => {
      inkFlush.current = null;
      inkFlushFirst.current = 0;
      setInks(inksRef.current);
      setStackVer((v) => v + 1);
    }, wait);
  }, []);
  const inkOf = useCallback((key: string) => inksRef.current[key], []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  // ---------------------------------------------------------------- start
  useEffect(() => {
    const sync = new SyncEngine(api);
    syncRef.current = sync;
    setSyncEngine(sync);
    const off = sync.listen({
      // 저장 상태는 SaveBadge가 직접 구독해요: "저장 중/저장됨"이 바뀌어도 판서 화면은 다시 그리지 않아요.
      onRemoteInk: (boardId, key, ink) => {
        // 다른 탭과 합쳐진 결과: 이 화면에만 있는 새 획은 절대 지우지 않고 더하기만 해요.
        if (activeRef.current?.boardId !== boardId) return;
        const cur = inksRef.current[key]?.items ?? [];
        const have = new Set(cur.map((x) => x.id));
        const extra = ink.items.filter((x) => !have.has(x.id));
        if (extra.length) setInksBoth({ ...inksRef.current, [key]: { v: 1, items: [...cur, ...extra] } });
      },
      onRemoteLayout: (boardId, layout) => {
        if (activeRef.current?.boardId === boardId) setActive((a) => (a ? { ...a, layout } : a));
      },
    });
    try {
      const t = window.localStorage.getItem("aimon-class-tool");
      if (t) setToolState({ ...DEFAULT_TOOL, ...JSON.parse(t), kind: "pen" });
      if (window.localStorage.getItem("aimon-class-autoshape") === "off") setAutoShapeState(false);
      if (window.localStorage.getItem("aimon-class-focus") === "on") setFocusState(true);
    } catch {
      /* default tool */
    }
    api
      .session()
      .then((s) => {
        setSession(s);
        if (s.status === "ended") setView("ended");
        if (s.status === "wrapped") setView("wrapup");
      })
      .catch((e) => setFatal(e.message));
    api.candidates().then(setCandidates).catch(() => undefined);
    api.unresolved().then(setUnres).catch(() => undefined);
    return () => {
      off();
      sync.dispose();
    };
  }, [api, setInksBoth]);

  useEffect(() => {
    if (drawer) return;
    api.candidates().then(setCandidates).catch(() => undefined);
  }, [api, drawer, session?.materials.length]);

  // 수업 중 학생이 새로 낸 제출본을 바로 보여 줘요: 20초마다·탭으로 돌아올 때 확인하고, 바뀐 때만 다시 그려요.
  const knownSubs = useRef<Set<string> | null>(null);
  const candSig = useRef("");
  useEffect(() => {
    if (view !== "class") return;
    let stop = false;
    const isSub = (c: Candidate) => ["homework", "fixpatch", "mock"].includes(c.group) && !!c.attempt_id === (c.group === "mock");
    const check = () => {
      if (stop || document.visibilityState === "hidden") return;
      api
        .candidates()
        .then((list) => {
          if (stop) return;
          const sig = list.map((c) => `${c.source_kind}:${c.source_id}:${c.review_state ?? ""}:${c.picked ? 1 : 0}`).join("|");
          const subs = list.filter(isSub).map((c) => `${c.source_kind}:${c.source_id}`);
          if (knownSubs.current) {
            const fresh = subs.filter((k) => !knownSubs.current!.has(k));
            if (fresh.length) setNotice(`학생이 새로 낸 파일 ${fresh.length}개가 들어왔어요. 자료 서랍 '학생 제출본'에서 볼 수 있어요.`);
          }
          knownSubs.current = new Set(subs);
          if (sig !== candSig.current) {
            candSig.current = sig;
            setCandidates(list);
          }
        })
        .catch(() => undefined);
    };
    check();
    const t = setInterval(check, 20000);
    const vis = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("focus", vis);
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("focus", vis);
    };
  }, [api, view]);

  function setAutoShape(on: boolean) {
    setAutoShapeState(on);
    try {
      window.localStorage.setItem("aimon-class-autoshape", on ? "on" : "off");
    } catch {
      /* fine */
    }
  }

  function setFocus(on: boolean) {
    setFocusState(on);
    if (!on) setBarHidden(false);
    try {
      window.localStorage.setItem("aimon-class-focus", on ? "on" : "off");
    } catch {
      /* fine */
    }
  }

  function enterFocus() {
    setFocus(true);
    setFsLost(false);
    if (isFullscreen() || isStandalone()) return;
    // iPhone Safari 등 Fullscreen API가 없으면 CSS 집중 모드만 (enterFullscreen이 false)
    wantFs.current = true;
    nativeFs.current = true;
    void enterFullscreen().then((ok) => {
      if (!ok) {
        nativeFs.current = false;
        wantFs.current = false;
      }
    });
  }

  function exitFocus() {
    setFocus(false);
    nativeFs.current = false;
    wantFs.current = false;
    setFsLost(false);
    if (isFullscreen()) void exitFullscreen();
  }

  const focusRef = useRef(focus);
  focusRef.current = focus;
  const enterFocusRef = useRef(enterFocus);
  enterFocusRef.current = enterFocus;
  const exitFocusRef = useRef(exitFocus);
  exitFocusRef.current = exitFocus;

  function setTool(t: Tool) {
    setToolState(t);
    try {
      window.localStorage.setItem("aimon-class-tool", JSON.stringify({ color: t.color, width: t.width, hlColor: t.hlColor, hlWidth: t.hlWidth, textSize: t.textSize }));
    } catch {
      /* fine */
    }
  }

  // 미저장 필기가 있으면 닫기 전에 물어봐요 (이 기기에는 이미 남아 있어요)
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => {
      if ((syncRef.current?.pending() ?? 0) > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  // ---------------------------------------------------------------- open a material / board
  const openBoardData = useCallback(
    async (board: Board, material: Material | null, opts: { pageKey?: string; ratio?: number; zoom?: number } = {}) => {
      const base: Base = board.base_file_id ? await loadBaseCached(api.sourceUrl("board", board.id)) : { kind: "none" };
      const sync = syncRef.current!;
      const h = await sync.hydrate(board.id, board.pages, board.layout, board.rev);
      const next: Record<string, Ink> = {};
      h.inks.forEach((ink, k) => (next[k] = ink));
      if (h.restored) setNotice(`이 기기에 남아 있던 저장 전 필기 ${h.restored}건을 되살렸어요. 곧 서버에 저장돼요.`);
      setInksBoth(next);
      setActive({ material, boardId: board.id, title: material?.title ?? board.title, base, layout: h.layout });
      return { base, layout: h.layout };
    },
    [api, setInksBoth],
  );

  const afterOpen = useCallback((opts: { pageKey?: string; ratio?: number; zoom?: number; fit?: boolean }, tries = 0) => {
    requestAnimationFrame(() => {
      const v = viewRef.current;
      if (!v) {
        if (tries < 30) afterOpen(opts, tries + 1); // the board mounts a frame or two after the data arrives
        return;
      }
      const z = opts.zoom && !opts.fit ? opts.zoom : v.fitZoom();
      setZoom(z);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (opts.pageKey) v.scrollToPage(opts.pageKey, opts.ratio);
          else v.scroller()?.scrollTo({ top: 0 });
        }),
      );
    });
  }, []);

  const openMaterial = useCallback(
    async (m: Material, opts: { pageKey?: string; ratio?: number; zoom?: number; fit?: boolean } = {}) => {
      const outgoing = activeRef.current?.material;
      const currentPosition = { ...positionRef.current, zoom: zoomRef.current };
      if (stateTimer.current) clearTimeout(stateTimer.current);
      if (outgoing) {
        positionByMaterial.current[String(outgoing.id)] = currentPosition;
        try { window.localStorage.setItem(`aimon-class-position:${session?.id}:${outgoing.id}`, JSON.stringify(currentPosition)); } catch { /* local restore is optional */ }
      }
      await syncRef.current?.flushNow(4000);
      let saved = positionByMaterial.current[String(m.id)];
      if (!saved) {
        try {
          const raw = window.localStorage.getItem(`aimon-class-position:${session?.id}:${m.id}`);
          if (raw) saved = JSON.parse(raw) as LastState;
        } catch { /* use the current reading position */ }
      }
      const restore = {
        pageKey: opts.pageKey ?? saved?.page_key ?? positionRef.current.pageKey,
        ratio: opts.ratio ?? saved?.scroll_ratio ?? positionRef.current.ratio,
        zoom: opts.zoom ?? saved?.zoom ?? zoomRef.current,
        fit: opts.fit,
      };
      setLoading(`${m.title} 여는 중…`);
      setDrawer(false);
      try {
        undo.current = [];
        redo.current = [];
        setStackVer((v) => v + 1);
        if (m.board_id) {
          const b = await api.board(m.board_id);
          await openBoardData(b, m, restore);
        } else {
          const base = await loadBaseCached(api.sourceUrl(m.source_kind, m.source_id));
          const n = pageCountOf(base);
          if (!n) throw new Error("열 수 없는 파일이에요.");
          setInksBoth({});
          setActive({ material: m, boardId: null, title: m.title, base, layout: Array.from({ length: n }, (_, i) => ({ key: `p${i + 1}`, src: "base" as const, n: i + 1 })) });
        }
        afterOpen(restore);
        setCurrent(restore.pageKey ?? null);
        positionByMaterial.current[String(m.id)] = { material_id: m.id, page_key: restore.pageKey, scroll_ratio: restore.ratio, zoom: restore.zoom };
        positionRef.current = { pageKey: restore.pageKey, ratio: restore.ratio, zoom: restore.zoom ?? zoomRef.current };
        void api.saveState({ material_id: m.id, board_id: m.board_id ?? undefined, page_key: restore.pageKey, scroll_ratio: restore.ratio, zoom: restore.zoom }).catch(() => undefined);
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "자료를 열지 못했어요.");
      } finally {
        setLoading("");
      }
    },
    [api, openBoardData, afterOpen, setInksBoth, session?.id],
  );

  // 새로고침·재실행: 마지막 자료·페이지·배율로
  useEffect(() => {
    if (!session || restored.current || view !== "class") return;
    restored.current = true;
    const ls = session.last_state;
    const m = session.materials.find((x) => x.id === ls.material_id) ?? null;
    if (m) void openMaterial(m, { pageKey: ls.page_key, ratio: undefined, zoom: ls.zoom, fit: ls.fit });
    else if (session.materials.length) void openMaterial(session.materials[0]);
    else setDrawer(true);
  }, [session, view, openMaterial]);

  /** 판서를 처음 시작하는 순간: 서버가 원본을 고정하고 판서 문서를 만들어요. */
  const ensureBoard = useCallback(async (): Promise<number> => {
    const a = activeRef.current;
    if (!a) throw new Error("자료가 없어요.");
    if (a.boardId) return a.boardId;
    if (!ensuring.current) {
      ensuring.current = (async () => {
        const b = await api.openBoard({ material_id: a.material!.id, page_count: pageCountOf(a.base) });
        await syncRef.current!.hydrate(b.id, b.pages, b.layout, b.rev);
        setActive((cur) => (cur && cur.material?.id === a.material?.id ? { ...cur, boardId: b.id } : cur));
        activeRef.current = activeRef.current ? { ...activeRef.current, boardId: b.id } : activeRef.current;
        undo.current.forEach((c) => c.materialId === a.material?.id && (c.boardId = b.id));
        redo.current.forEach((c) => c.materialId === a.material?.id && (c.boardId = b.id));
        api.session().then(setSession).catch(() => undefined);
        return b.id;
      })().finally(() => (ensuring.current = null));
    }
    return ensuring.current;
  }, [api]);

  // ---------------------------------------------------------------- 필기 commits / undo
  const applyInk = useCallback(
    (key: string, add: InkItem[], remove: InkItem[]) => {
      const cur = inksRef.current[key] ?? emptyInk();
      const rm = new Set(remove.map((x) => x.id));
      const items = cur.items.filter((x) => !rm.has(x.id)).concat(add.filter((x) => !cur.items.some((y) => y.id === x.id)));
      const ink: Ink = { v: 1, items };
      if (rm.size) setInksBoth({ ...inksRef.current, [key]: ink });
      else setInksSoon({ ...inksRef.current, [key]: ink });
      const a = activeRef.current;
      void (async () => {
        try {
          const bid = await ensureBoard();
          if (activeRef.current?.boardId !== bid && a?.boardId && a.boardId !== bid) return;
          await syncRef.current!.change(bid, key, ink, Array.from(rm));
        } catch (e) {
          setNotice(e instanceof Error ? e.message : "필기를 저장하지 못했어요. 이 기기에는 남아 있어요.");
        }
      })();
    },
    [ensureBoard, setInksBoth, setInksSoon],
  );

  const onCommit = useCallback(
    (key: string, c: Commit) => {
      if (!writable) return;
      const a = activeRef.current;
      undo.current.push({ boardId: a?.boardId ?? null, materialId: a?.material?.id ?? null, kind: "ink", key, add: c.add ?? [], remove: c.remove ?? [] });
      if (undo.current.length > 200) undo.current.shift();
      redo.current = [];
      if (c.remove?.length) setStackVer((v) => v + 1); // plain strokes: the undo button catches up with the ink flush
      applyInk(key, c.add ?? [], c.remove ?? []);
      const m = a?.material;
      if (m && m.status === "planned" && !patchedMaterials.current.has(m.id)) {
        patchedMaterials.current.add(m.id);
        api.patchMaterial(m.id, { status: "in_progress" }).then((x) => setSession((s) => (s ? { ...s, materials: s.materials.map((y) => (y.id === x.id ? x : y)) } : s))).catch(() => undefined);
        setActive((cur) => (cur && cur.material ? { ...cur, material: { ...cur.material, status: "in_progress" } } : cur));
      }
    },
    [api, applyInk, writable],
  );

  const insertSticker = (sticker: StickerDef) => {
    const key = curKey();
    if (!key || !activeRef.current) return;
    const count = (inksRef.current[key]?.items ?? []).filter((it) => it.t === "sticker").length;
    onCommit(key, { add: [{ id: newId(), t: "sticker", c: sticker.color, size: 32,
      at: [40 + (count % 4) * 22, 55 + (count % 6) * 28], text: sticker.text, motif: sticker.motif, rot: 0 }] });
    setStickerOpen(false);
    setTool({ ...tool, kind: "select" });
  };

  const setLayout = useCallback(
    async (next: LayoutItem[], record = true) => {
      const a = activeRef.current;
      if (!a || !writable) return;
      if (record) {
        undo.current.push({ boardId: a.boardId, materialId: a.material?.id ?? null, kind: "layout", before: a.layout, after: next });
        redo.current = [];
        setStackVer((v) => v + 1);
      }
      setActive({ ...a, layout: next });
      try {
        const bid = await ensureBoard();
        await syncRef.current!.changeLayout(bid, next);
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "페이지 구성을 저장하지 못했어요.");
      }
    },
    [ensureBoard, writable],
  );

  const doUndo = useCallback(() => {
    const c = undo.current.pop();
    if (!c) return;
    const a = activeRef.current;
    if (!a || (c.boardId ?? null) !== (a.boardId ?? null)) {
      undo.current = [];
      setStackVer((v) => v + 1);
      return;
    }
    redo.current.push(c);
    setStackVer((v) => v + 1);
    if (c.kind === "ink") applyInk(c.key, c.remove, c.add);
    else void setLayout(c.before, false);
  }, [applyInk, setLayout]);

  const doRedo = useCallback(() => {
    const c = redo.current.pop();
    if (!c) return;
    undo.current.push(c);
    setStackVer((v) => v + 1);
    if (c.kind === "ink") applyInk(c.key, c.add, c.remove);
    else void setLayout(c.after, false);
  }, [applyInk, setLayout]);

  // ---------------------------------------------------------------- pages
  function curKey(): string | null {
    return viewRef.current?.currentPage() ?? current;
  }

  function insertAfter(kind: "blank" | "space") {
    const a = activeRef.current;
    if (!a) return;
    const key = curKey();
    const idx = Math.max(0, a.layout.findIndex((x) => x.key === key));
    const item: LayoutItem = kind === "blank" ? { key: `b${newId().slice(0, 8)}`, src: "blank", bg: "grid" } : { key: `s${newId().slice(0, 8)}`, src: "space", h: 0.5, bg: "plain" };
    const next = [...a.layout.slice(0, idx + 1), item, ...a.layout.slice(idx + 1)];
    void setLayout(next);
    setTimeout(() => viewRef.current?.scrollToPage(item.key), 120);
  }

  function movePage(key: string, dir: -1 | 1) {
    const a = activeRef.current;
    if (!a) return;
    const vis = visibleLayout(a.layout);
    const i = vis.findIndex((x) => x.key === key);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= vis.length) return;
    const order = [...vis];
    [order[i], order[j]] = [order[j], order[i]];
    const hidden = a.layout.filter((x) => x.hidden);
    void setLayout([...order, ...hidden]);
  }

  function removePage(key: string) {
    const a = activeRef.current;
    if (!a) return;
    void setLayout(a.layout.map((x) => (x.key === key ? { ...x, hidden: true } : x)));
  }

  // ---------------------------------------------------------------- 마지막 위치
  const onCurrent = useCallback(
    (key: string, ratio: number) => {
      setCurrent(key);
      positionRef.current = { pageKey: key, ratio, zoom: zoomRef.current };
      if (stateTimer.current) clearTimeout(stateTimer.current);
      stateTimer.current = setTimeout(() => {
        const a = activeRef.current;
        if (!a?.material) return;
        const state = { material_id: a.material.id, board_id: a.boardId ?? undefined, page_key: key, zoom: zoomRef.current, scroll_ratio: Math.round(ratio * 1000) / 1000 };
        positionByMaterial.current[String(a.material.id)] = state;
        try { window.localStorage.setItem(`aimon-class-position:${session?.id}:${a.material.id}`, JSON.stringify(state)); } catch { /* local restore is optional */ }
        void api.saveState(state).catch(() => undefined);
      }, 1500);
    },
    [api, session?.id],
  );

  const submissionCandidates = useMemo(() => candidates.filter((c) => ["homework", "fixpatch", "mock"].includes(c.group))
    .sort((a, b) => Number(a.review_state !== "waiting") - Number(b.review_state !== "waiting") || new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime()), [candidates]);
  const activeSubmissionIndex = active?.material ? submissionCandidates.findIndex((c) => c.source_kind === active.material?.source_kind && c.source_id === active.material?.source_id) : -1;

  async function stepSubmission(delta: -1 | 1) {
    const next = submissionCandidates[activeSubmissionIndex + delta];
    if (!next || !session) return;
    try {
      let material = session.materials.find((m) => m.source_kind === next.source_kind && m.source_id === next.source_id);
      if (!material) {
        const updated = await api.setMaterials([...session.materials.map((m) => ({ source_kind: m.source_kind, source_id: m.source_id })), { source_kind: next.source_kind, source_id: next.source_id }]);
        setSession(updated);
        material = updated.materials.find((m) => m.source_kind === next.source_kind && m.source_id === next.source_id);
      }
      if (material) await openMaterial(material);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "다른 제출본을 열지 못했어요.");
    }
  }

  // ---------------------------------------------------------------- 미해결
  const marks = useMemo(() => {
    const out: Record<string, string> = {};
    if (!active?.boardId) return out;
    for (const u of unres) if (!u.resolved && u.board_id === active.boardId) out[u.page_key] = u.question_no ? `미해결 ${u.question_no}번` : "미해결";
    return out;
  }, [unres, active?.boardId]);

  async function addMark(q: string, memo: string) {
    const key = markFor!;
    const bid = await ensureBoard();
    await syncRef.current!.flushNow(5000);
    const u = await api.addUnresolved({ board_id: bid, page_key: key, question_no: q || undefined, memo: memo || undefined, view: { zoom } });
    setUnres([...unres.filter((x) => x.id !== u.id), u]);
    setMarkFor(null);
    setSession(await api.session());
  }

  async function goUnresolved(u: Unresolved) {
    setUnresOpen(false);
    let s = session!;
    let m = s.materials.find((x) => x.board_id === u.board_id);
    if (!m) {
      s = await api.setMaterials([...s.materials.map((x) => ({ source_kind: x.source_kind, source_id: x.source_id })), { source_kind: "board", source_id: u.board_id }]);
      setSession(s);
      m = s.materials.find((x) => x.board_id === u.board_id);
    }
    if (!m) return;
    if (activeRef.current?.boardId === u.board_id) {
      if (u.view.zoom) setZoom(u.view.zoom);
      setTimeout(() => viewRef.current?.scrollToPage(u.page_key), 60);
    } else await openMaterial(m, { pageKey: u.page_key, zoom: u.view.zoom });
  }

  async function resolve(u: Unresolved, resolved: boolean) {
    const x = await api.patchUnresolved(u.id, { resolved });
    setUnres(unres.map((y) => (y.id === x.id ? x : y)));
    setSession(await api.session());
  }

  // ---------------------------------------------------------------- export / blank
  const exportBoard = useCallback(
    async (m: Material, download: boolean): Promise<Uint8Array | null> => {
      const a = activeRef.current;
      let base: Base, layout: LayoutItem[], pages: Record<string, Ink | undefined>;
      if (a && ((m.board_id && a.boardId === m.board_id) || a.material?.id === m.id)) {
        await syncRef.current?.flushNow(4000);
        base = a.base;
        layout = a.layout;
        pages = inksRef.current;
      } else {
        if (!m.board_id) return null;
        const b = await api.board(m.board_id);
        base = b.base_file_id ? await loadBaseCached(api.sourceUrl("board", b.id)) : { kind: "none" };
        layout = b.layout;
        pages = Object.fromEntries(b.pages.map((p) => [p.key, p.ink]));
      }
      const bytes = await exportBoardPdf(base, layout, pages);
      if (download) downloadBytes(bytes, `${m.title} 필기본`);
      return bytes;
    },
    [api],
  );

  async function newBlank() {
    setDrawer(false);
    setLoading("백지 판서 만드는 중…");
    try {
      const b = await api.openBoard({ blank: true });
      const s = await api.session();
      setSession(s);
      const m = s.materials.find((x) => x.board_id === b.id) ?? null;
      undo.current = [];
      redo.current = [];
      await openBoardData(b, m);
      afterOpen({});
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "만들지 못했어요.");
    } finally {
      setLoading("");
    }
  }

  // ---------------------------------------------------------------- 종료
  async function endClass() {
    setEnding(true);
    const ok = await syncRef.current!.flushNow(15_000);
    if (!ok) {
      setEnding(false);
      setConfirmEnd(false);
      setNotice("아직 저장되지 않은 필기가 있어요. 연결을 확인한 뒤 다시 종료해 주세요. (필기는 이 기기에 남아 있어요)");
      return;
    }
    try {
      setSession(await api.end());
      setView("ended");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "종료하지 못했어요.");
    } finally {
      setEnding(false);
      setConfirmEnd(false);
    }
  }

  async function backToClass() {
    try {
      const s = await api.resume();
      setSession(s);
      setView("class");
      restored.current = false;
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "돌아가지 못했어요.");
    }
  }

  // ---------------------------------------------------------------- 전체 화면 (집중 모드)
  // 집중 모드에서 켠 브라우저 전체 화면이 풀리면:
  //  - 파일 선택 창·내려받기 때문에 브라우저가 푼 경우 → 집중 모드는 그대로, 다음 터치 한 번에 다시 켜요.
  //  - 선생님이 Esc·스와이프로 직접 나간 경우 → 집중 모드도 함께 끝내요.
  useEffect(() => {
    const off = onFullscreenChange(() => {
      if (isFullscreen()) {
        setFsLost(false);
        return;
      }
      if (wantFs.current && lostByBrowser()) {
        setFsLost(true);
        return;
      }
      wantFs.current = false;
      setFsLost(false);
      if (nativeFs.current) {
        nativeFs.current = false;
        setFocusState(false);
        setBarHidden(false);
        try {
          window.localStorage.setItem("aimon-class-focus", "off");
        } catch {
          /* fine */
        }
      }
    });
    // 파일 선택 창을 열거나 파일을 내려받기 직전을 표시 (Chrome은 이때 전체 화면을 강제로 풀어요)
    const mark = (e: Event) => {
      const t = e.target as Element | null;
      if (t?.closest?.('input[type="file"], a[download]')) markFullscreenRisk();
    };
    window.addEventListener("click", mark, true);
    return () => {
      off();
      window.removeEventListener("click", mark, true);
    };
  }, []);

  // 브라우저가 풀어 버린 전체 화면: 다음 터치·클릭·키 입력 한 번에 다시 켜요 (사용자 입력이 있어야 켤 수 있어요).
  useEffect(() => {
    if (!fsLost) return;
    const again = (e: Event) => {
      if ((e.target as Element | null)?.closest?.("[data-fs-dismiss]")) return;
      if (!wantFs.current || isFullscreen()) return;
      nativeFs.current = true;
      void enterFullscreen().then((ok) => ok && setFsLost(false));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        exitFocusRef.current();
        return;
      }
      again(e);
    };
    window.addEventListener("pointerup", again, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerup", again, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [fsLost]);

  // ---------------------------------------------------------------- keyboard
  useEffect(() => {
    if (view !== "class") return;
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        doRedo();
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void syncRef.current?.flushNow();
        return;
      }
      if (mod || e.altKey) return;
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }
      const k = e.key.toLowerCase();
      const map: Record<string, Tool["kind"]> = { p: "pen", h: "hl", e: "eraser", t: "text", v: "pan" };
      if (map[k] && writable) setTool({ ...tool, kind: map[k] });
      else if (k === "m") setDrawer((d) => !d);
      else if (k === "f") (focusRef.current ? exitFocusRef.current() : enterFocusRef.current());
      else if (k === "0") setZoom(viewRef.current?.fitZoom() ?? 1);
      else if (k === "=" || k === "+") setZoom((z) => Math.min(4, Math.round(z * 1.15 * 100) / 100));
      else if (k === "-") setZoom((z) => Math.max(0.3, Math.round((z / 1.15) * 100) / 100));
      else if (k === "]" || k === "[") {
        const a = activeRef.current;
        if (!a) return;
        const vis = visibleLayout(a.layout);
        const i = vis.findIndex((x) => x.key === curKey());
        const j = Math.max(0, Math.min(vis.length - 1, i + (k === "]" ? 1 : -1)));
        viewRef.current?.scrollToPage(vis[j].key);
      } else if (k === "escape") {
        setDrawer(false);
        setUnresOpen(false);
        setStickerOpen(false);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [view, tool, writable, doUndo, doRedo]);

  // ---------------------------------------------------------------- render
  if (fatal) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-center">
        <div>
          <p className="m-0 text-[15px] text-[#6A6A6A]">AIMON CLASS</p>
          <p className="m-0 mt-2 text-[18px] font-semibold">{fatal}</p>
        </div>
      </main>
    );
  }
  if (!session) return <main className="flex min-h-screen items-center justify-center text-[16px] text-[#5C5C5C]">수업을 여는 중…</main>;

  if (view === "ended") {
    const done = session.materials.filter((m) => m.status === "done" || m.status === "in_progress" || m.status === "unresolved").length;
    return (
      <EndScreen
        minutes={Math.round(elapsed(session) / 60)}
        materials={done}
        unresolved={session.open_unresolved}
        onWrapup={() => setView("wrapup")}
        onBack={backToClass}
      />
    );
  }
  if (view === "wrapup") return <WrapupView api={api} studentName={session.student_name} onBack={backToClass} />;

  void stackVer;
  const vis = active ? visibleLayout(active.layout) : [];
  const pageIdx = active && current ? vis.findIndex((x) => x.key === current) + 1 : 0;
  const openCount = unres.filter((u) => !u.resolved).length;

  return (
    <main className="class-root fixed inset-0 flex flex-col overflow-hidden bg-[#E9E9EC] text-[#111]" data-focus={focus ? "on" : "off"}>
      {focus ? (
        <FocusBar
          hidden={barHidden}
          onHide={() => setBarHidden(true)}
          onShow={() => setBarHidden(false)}
          onExit={exitFocus}
          onEnd={() => setConfirmEnd(true)}
          title={active?.title ?? "자료를 골라 주세요"}
          pageLabel={active ? (pageIdx ? `${pageIdx} / ${vis.length}` : `${vis.length}쪽`) : ""}
          drawer={drawer}
          onDrawer={() => setDrawer((d) => !d)}
          openCount={openCount}
          unresOpen={unresOpen}
          onUnres={() => setUnresOpen((o) => !o)}
          save={syncEngine ? <SaveBadge sync={syncEngine} local={persistent} /> : null}
          timer={<Timer session={session} onToggle={async () => setSession(session.paused_at ? await api.resume() : await api.pause())} />}
        />
      ) : null}
      {!focus ? (
      <header className="z-30 flex h-[52px] shrink-0 select-none items-center gap-2 border-b border-[#E2E2E2] bg-white px-2 [-webkit-touch-callout:none]" style={{ paddingLeft: "max(8px, env(safe-area-inset-left))", paddingRight: "max(8px, env(safe-area-inset-right))", boxSizing: "content-box", paddingTop: "env(safe-area-inset-top)" }}>
        <button type="button" onClick={() => setDrawer((d) => !d)} aria-expanded={drawer} className="flex h-10 items-center gap-2 rounded-xl px-3 text-[15px] font-semibold hover:bg-[#F2F2F2]" title="수업 자료 (M)">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
          자료 {session.materials.length}
        </button>
        <span className="hidden shrink-0 rounded-lg bg-[#F2F2F2] px-2 py-1 text-[14px] font-semibold lg:inline">{session.student_name}</span>
        <div className="min-w-0 flex-1 truncate text-[15px]">
          {activeSubmissionIndex >= 0 ? <span className="mr-2 text-[11px] font-semibold text-[#686868]">학생 제출본</span> : null}
          <b>{active?.title ?? "자료를 골라 주세요"}</b>
          {active ? <span className="ml-2 text-[#6A6A6A]">{pageIdx ? `${pageIdx} / ${vis.length}` : `${vis.length}쪽`}</span> : null}
        </div>
        {activeSubmissionIndex >= 0 ? <div className="flex shrink-0 items-center gap-1">
          <IconBtn label="이전 제출본" onClick={() => void stepSubmission(-1)} text="‹" disabled={activeSubmissionIndex <= 0} />
          <IconBtn label="다음 제출본" onClick={() => void stepSubmission(1)} text="›" disabled={activeSubmissionIndex >= submissionCandidates.length - 1} />
        </div> : null}
        {active ? (
          <div className="hidden items-center gap-1 lg:flex">
            <IconBtn label="축소 (-)" onClick={() => setZoom((z) => Math.max(0.3, Math.round((z / 1.15) * 100) / 100))} text="−" />
            <button type="button" onClick={() => setZoom(viewRef.current?.fitZoom() ?? 1)} className="h-9 min-w-[64px] rounded-lg px-2 text-[14px] tabular-nums hover:bg-[#F2F2F2]" title="화면 맞춤 (0)">
              {Math.round(zoom * 100)}%
            </button>
            <IconBtn label="확대 (+)" onClick={() => setZoom((z) => Math.min(4, Math.round(z * 1.15 * 100) / 100))} text="+" />
            <IconBtn label="페이지 목록" onClick={() => setRail((r) => !r)} text="▤" pressed={rail} />
          </div>
        ) : null}
        <button
          type="button"
          aria-label={`미해결 ${openCount}개`}
          title={`미해결 ${openCount}개`}
          onClick={() => setUnresOpen((o) => !o)}
          aria-expanded={unresOpen}
          className={`flex h-9 items-center gap-1 rounded-lg px-2 text-[14px] font-semibold hover:bg-[#F2F2F2] ${openCount ? "text-[#D63A1E]" : "text-[#6A6A6A]"}`}
        >
          <HandBox state={openCount ? "attention" : "checked"} size={20} />
          <span className="hidden md:inline">미해결 {openCount}</span>
        </button>
        {syncEngine ? <SaveBadge sync={syncEngine} local={persistent} /> : null}
        <Timer session={session} onToggle={async () => setSession(session.paused_at ? await api.resume() : await api.pause())} />
        <button type="button" onClick={enterFocus} aria-label="전체 화면 (F)" title="전체 화면 (F)" className="flex h-10 items-center gap-1 rounded-xl px-2 text-[14px] font-semibold ring-1 ring-[#DADADA] hover:bg-[#F2F2F2]">
          <FullIcon out={false} />
          <span className="hidden sm:inline">전체 화면</span>
        </button>
        <button type="button" onClick={() => setConfirmEnd(true)} className="h-10 rounded-xl bg-[#111] px-4 text-[15px] font-semibold text-white">
          수업 종료
        </button>
      </header>
      ) : null}

      {fsLost && !notice ? (
        <div role="status" className="absolute left-1/2 top-[60px] z-40 flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl bg-[#111] px-4 py-2 text-[14px] text-white shadow-lg">
          <span>브라우저가 전체 화면을 풀었어요 · 화면을 한 번 누르면 다시 켜져요</span>
          <button type="button" data-fs-dismiss onClick={exitFocus} className="text-[#BDBDBD]">
            나가기
          </button>
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="absolute left-1/2 top-[60px] z-40 flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl bg-[#111] px-4 py-2 text-[14px] text-white shadow-lg">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} className="text-[#BDBDBD]">
            닫기
          </button>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
        {drawer ? (
          <div className="absolute inset-y-0 left-0 z-30">
            <MaterialsDrawer
              api={api}
              session={session}
              activeId={active?.material?.id ?? null}
              onSession={setSession}
              onOpen={(m) => openMaterial(m)}
              onClose={() => setDrawer(false)}
              onPhotoPdf={(preset) => setPhoto(preset)}
              onBlank={newBlank}
              onExportBoard={exportBoard}
            />
          </div>
        ) : null}

        <div className="relative min-w-0 flex-1">
          {active ? (
            <BoardView
              ref={viewRef}
              base={active.base}
              layout={active.layout}
              inks={inks}
              tool={writable ? tool : null}
              zoom={zoom}
              onZoom={setZoom}
              onCommit={onCommit}
              onCurrent={onCurrent}
              marks={marks}
              spaceHeld={spaceHeld}
              autoShape={autoShape}
              inkOf={inkOf}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-center">
              <div>
                <p className="m-0 text-[18px] font-semibold">{loading || "오늘 쓸 자료를 열어 주세요"}</p>
                {!loading ? (
                  <div className="mt-4 flex justify-center gap-2">
                    <button type="button" onClick={() => setDrawer(true)} className="h-12 rounded-xl bg-[#111] px-5 text-[15px] font-semibold text-white">
                      수업 자료 열기
                    </button>
                    {writable ? (
                      <button type="button" onClick={newBlank} className="h-12 rounded-xl bg-white px-5 text-[15px] ring-1 ring-[#DADADA]">
                        백지 판서
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          )}
          {loading && active ? <div className="absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-lg bg-white px-3 py-1 text-[14px] shadow">{loading}</div> : null}

          {active && writable ? (
            <div className="pointer-events-none absolute inset-x-0 z-20 flex justify-center" style={{ bottom: "max(16px, calc(env(safe-area-inset-bottom) + 8px))" }}>
              <Toolbar
                tool={tool}
                setTool={setTool}
                canUndo={undo.current.length > 0}
                canRedo={redo.current.length > 0}
                onUndo={doUndo}
                onRedo={doRedo}
                more={[
                  { id: "stickers", label: "손그림 스티커", onClick: () => setStickerOpen(true) },
                  {
                    id: "autoshape",
                    label: autoShape ? "직선·도형 자동 보정 끄기" : "직선·도형 자동 보정 켜기",
                    hint: "펜을 0.5초 멈추면 보정",
                    onClick: () => setAutoShape(!autoShape),
                  },
                  { id: "blank", label: "빈 페이지 추가", hint: "지금 페이지 뒤", onClick: () => insertAfter("blank") },
                  { id: "space", label: "풀이 공간 추가", hint: "지금 페이지 아래", onClick: () => insertAfter("space") },
                  { id: "mark", label: "이 페이지 미해결로 남기기", onClick: () => setMarkFor(curKey()) },
                  { id: "rail", label: rail ? "페이지 목록 닫기" : "페이지 목록·이동·삭제", onClick: () => setRail((r) => !r) },
                  {
                    id: "export",
                    label: "필기 포함 PDF 받기",
                    onClick: () => {
                      const m = active.material;
                      if (m) void exportBoard({ ...m, board_id: active.boardId ?? m.board_id }, true).catch((e) => setNotice(e.message));
                      else if (active.boardId) void exportBoardPdf(active.base, active.layout, inksRef.current).then((b) => downloadBytes(b, `${active.title} 필기본`));
                    },
                  },
                  { id: "newblank", label: "새 백지 판서", onClick: newBlank },
                ]}
              />
            </div>
          ) : null}

          {active && writable && stickerOpen ? <StickerPalette onInsert={insertSticker} onClose={() => setStickerOpen(false)} /> : null}

          {unresOpen ? (
            <UnresolvedPanel
              items={unres}
              onGo={goUnresolved}
              onResolve={(u) => resolve(u, true)}
              onReopen={(u) => resolve(u, false)}
              onClose={() => setUnresOpen(false)}
              readOnly={!writable}
            />
          ) : null}
        </div>

        {rail && active ? (
          <PageRail
            base={active.base}
            layout={active.layout}
            inks={inks}
            current={current}
            marks={marks}
            onGo={(k) => viewRef.current?.scrollToPage(k)}
            onMove={movePage}
            onRemove={removePage}
            onClose={() => setRail(false)}
            readOnly={!writable}
          />
        ) : null}
      </div>

      {markFor && active ? (
        <MarkDialog
          pageLabel={`${active.title} · ${vis.findIndex((x) => x.key === markFor) + 1}페이지`}
          onSave={addMark}
          onClose={() => setMarkFor(null)}
        />
      ) : null}
      {photo ? (
        <PhotoPdfDialog
          api={api}
          preset={photo}
          onClose={() => setPhoto(null)}
          onDone={(s) => {
            setSession(s);
            setPhoto(null);
            setNotice("사진을 PDF로 묶어 오늘 자료에 넣었어요.");
            setDrawer(true);
          }}
        />
      ) : null}
      {confirmEnd ? (
        <div role="dialog" aria-modal="true" aria-label="수업 종료" className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div className="w-[min(380px,100%)] rounded-2xl bg-white p-5 shadow-xl">
            <h2 className="m-0 text-[18px] font-bold">수업을 마칠까요?</h2>
            <p className="m-0 mt-2 text-[15px] text-[#5C5C5C]">필기를 모두 저장한 뒤 이 탭에서 마무리 화면으로 넘어가요. 관리자 화면으로 가지 않아요.</p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmEnd(false)} disabled={ending} className="h-11 rounded-xl px-4 text-[15px] hover:bg-[#F2F2F2]">
                계속 수업
              </button>
              <button type="button" onClick={endClass} disabled={ending} className="h-11 rounded-xl bg-[#111] px-5 text-[15px] font-semibold text-white disabled:opacity-50">
                {ending ? "저장하는 중…" : "수업 종료"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

function elapsed(s: Session): number {
  const skew = Date.parse(s.server_now) - Date.now();
  const now = Date.now() + skew;
  const end = s.ended_at ? Date.parse(s.ended_at) : now;
  let paused = s.paused_seconds * 1000;
  if (s.paused_at) paused += end - Date.parse(s.paused_at);
  return Math.max(0, (end - Date.parse(s.started_at) - paused) / 1000);
}

function FullIcon({ out }: { out: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {out ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /> : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
    </svg>
  );
}

/** 집중 모드 상단 플로팅 바. 숨겨도 '도구 보이기 · 전체 화면 나가기 · 수업 종료'는 항상 남아요. */
function FocusBar(props: {
  hidden: boolean;
  onHide: () => void;
  onShow: () => void;
  onExit: () => void;
  onEnd: () => void;
  title: string;
  pageLabel: string;
  drawer: boolean;
  onDrawer: () => void;
  openCount: number;
  unresOpen: boolean;
  onUnres: () => void;
  save: ReactNode;
  timer: ReactNode;
}) {
  const pos = { top: "max(8px, calc(env(safe-area-inset-top) + 4px))", right: "max(8px, env(safe-area-inset-right))" } as const;
  const chip = "flex h-10 items-center gap-1 rounded-xl px-2 text-[14px] font-semibold hover:bg-[#F2F2F2]";
  if (props.hidden) {
    return (
      <div role="toolbar" aria-label="수업 도구 (숨김)" className="absolute z-40 flex items-center gap-1 rounded-2xl border border-[#E2E2E2] bg-white/90 p-1 shadow-[0_4px_16px_rgba(0,0,0,.12)] backdrop-blur" style={pos}>
        <button type="button" onClick={props.onShow} aria-label="도구 보이기" title="도구 보이기" className={chip}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
        <button type="button" onClick={props.onExit} aria-label="전체 화면 나가기" title="전체 화면 나가기 (F)" className={chip}>
          <FullIcon out />
        </button>
        <button type="button" onClick={props.onEnd} className="h-10 rounded-xl bg-[#111] px-3 text-[14px] font-semibold text-white">종료</button>
      </div>
    );
  }
  return (
    <div role="toolbar" aria-label="수업 도구" className="absolute z-40 flex max-w-[calc(100vw-16px)] items-center gap-1 rounded-2xl border border-[#E2E2E2] bg-white/95 p-1 shadow-[0_4px_16px_rgba(0,0,0,.12)] backdrop-blur" style={pos}>
      <button type="button" onClick={props.onDrawer} aria-expanded={props.drawer} aria-label="수업 자료" title="수업 자료 (M)" className={chip}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      </button>
      <span className="hidden min-w-0 max-w-[26vw] truncate px-1 text-[13px] md:inline" title={props.title}>{props.title}</span>
      {props.pageLabel ? <span className="shrink-0 px-1 text-[13px] tabular-nums text-[#6A6A6A]">{props.pageLabel}</span> : null}
      <button type="button" onClick={props.onUnres} aria-expanded={props.unresOpen} aria-label={`미해결 ${props.openCount}개`} title={`미해결 ${props.openCount}개`} className={`${chip} ${props.openCount ? "text-[#D63A1E]" : "text-[#6A6A6A]"}`}>
        <HandBox state={props.openCount ? "attention" : "checked"} size={18} />
        <span className="tabular-nums">{props.openCount}</span>
      </button>
      {props.save}
      {props.timer}
      <button type="button" onClick={props.onHide} aria-label="도구 숨기기" title="도구 숨기기" className={chip}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
      </button>
      <button type="button" onClick={props.onExit} aria-label="전체 화면 나가기" title="전체 화면 나가기 (F)" className={chip}>
        <FullIcon out />
      </button>
      <button type="button" onClick={props.onEnd} className="h-10 shrink-0 rounded-xl bg-[#111] px-3 text-[14px] font-semibold text-white">수업 종료</button>
    </div>
  );
}

/** 홈 화면에 추가해 연 경우(PWA standalone): 이미 브라우저 UI가 없어요. */
function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true || window.matchMedia?.("(display-mode: fullscreen)").matches === true;
}

function Timer({ session, onToggle }: { session: Session; onToggle: () => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = Math.floor(elapsed(session));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const txt = `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`;
  return (
    <button type="button" onClick={onToggle} title={session.paused_at ? "다시 시작" : "잠깐 멈춤"} className={`h-9 min-w-[76px] rounded-lg px-2 text-[15px] font-semibold tabular-nums ${session.paused_at ? "bg-[#FFF4D6] text-[#8A5A00]" : "hover:bg-[#F2F2F2]"}`}>
      {session.paused_at ? "❚❚ " : ""}
      {txt}
    </button>
  );
}

/** Subscribes to the save engine itself, so status changes repaint only this badge — never the board. */
const SaveBadge = memo(function SaveBadge({ sync, local }: { sync: SyncEngine; local: boolean }) {
  const [st, setSt] = useState<{ s: SaveState; n: number; m: string }>({ s: "saved", n: 0, m: "" });
  useEffect(() => sync.listen({ onStatus: (s, n, m) => setSt((p) => (p.s === s && p.n === n && p.m === (m ?? "") ? p : { s, n, m: m ?? "" })) }), [sync]);
  const { s, n, m } = st;
  const map = {
    saved: { c: "#1F9D55", t: "저장됨" },
    saving: { c: "#9A9A9A", t: "저장 중" },
    offline: { c: "#E07B00", t: "연결 끊김 · 이 기기에 보관 중" },
    error: { c: "#D3302F", t: "저장 실패" },
  }[s];
  const title = `${map.t}${n ? ` (${n}건 대기)` : ""}${m ? ` — ${m}` : ""}${local ? "" : " · 이 브라우저는 임시 저장소를 쓸 수 없어요"}`;
  return (
    <span role="status" aria-live="polite" title={title} className="flex h-9 items-center gap-[6px] rounded-lg px-2 text-[13px] text-[#555]">
      <span className="h-[9px] w-[9px] rounded-full" style={{ background: map.c }} aria-hidden="true" />
      <span className={s === "saved" || s === "saving" ? "hidden md:inline" : ""}>{map.t}</span>
    </span>
  );
});

function IconBtn({ label, text, onClick, pressed, disabled }: { label: string; text: string; onClick: () => void; pressed?: boolean; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className={`h-9 w-9 rounded-lg text-[18px] disabled:opacity-30 ${pressed ? "bg-[#111] text-white" : "hover:bg-[#F2F2F2]"}`}>
      {text}
    </button>
  );
}
