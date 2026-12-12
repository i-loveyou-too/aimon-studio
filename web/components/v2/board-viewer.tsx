"use client";

/**
 * 판서 뷰어 (보기 전용) — 학생 판서 모아보기(2.3)와 관리자 수업 자료 탭(2.3.1)이 같이 써요.
 * 확대·축소(버튼, 두 손가락, Ctrl+휠), 페이지 이동(버튼, ←/→), 전체 화면. 그리기는 기존 CLASS BoardView 그대로.
 * 무엇을 보여 줄지(data)와 위쪽 버튼(actions)은 부르는 화면이 정해요.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Ink, LayoutItem } from "@/lib/class/api";
import { visibleLayout } from "@/lib/class/ink";
import type { Base } from "@/lib/class/pdf";
import { enterFullscreen, exitFullscreen, fullscreenSupported, isFullscreen, onFullscreenChange } from "@/lib/class/fullscreen";
import { BoardView, type BoardViewHandle } from "@/components/class/board-view";

const MIN_Z = 0.3;
const MAX_Z = 4;

export type ViewerData = { base: Base; layout: LayoutItem[]; pages: Record<string, Ink> };
export type ViewerSibling = { id: number; label: string };

export function BoardViewer({
  data,
  error,
  title,
  subtitle,
  onBack,
  actions,
  siblings = [],
  currentId,
  onPick,
}: {
  data: ViewerData | null;
  error?: string;
  title: string;
  subtitle?: string | null;
  onBack: () => void;
  actions?: ReactNode;
  siblings?: ViewerSibling[];
  currentId?: number;
  onPick?: (id: number) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(1);
  const [pageIdx, setPageIdx] = useState(0);
  const [focus, setFocus] = useState(false); // 전체 화면: 위·아래 막대를 숨기고 자료만
  const view = useRef<BoardViewHandle | null>(null);

  useEffect(() => {
    setPageIdx(0);
    if (!data) return;
    requestAnimationFrame(() => {
      const f = view.current?.fitZoom() ?? 1;
      setFit(f);
      setZoom(f);
    });
  }, [data]);

  // 브라우저 전체 화면이 Esc 등으로 풀리면 막대도 다시 보여요.
  useEffect(() => onFullscreenChange(() => !isFullscreen() && setFocus(false)), []);
  useEffect(() => () => void (isFullscreen() && exitFullscreen()), []);

  const layout = useMemo(() => data?.layout ?? [], [data]);
  const pages = useMemo(() => data?.pages ?? {}, [data]);
  const keys = useMemo(() => visibleLayout(layout).map((it) => it.key), [layout]);
  const total = keys.length;

  const goPage = useCallback(
    (i: number) => {
      const next = Math.max(0, Math.min(total - 1, i));
      if (!keys[next]) return;
      view.current?.scrollToPage(keys[next]);
      setPageIdx(next);
    },
    [keys, total],
  );

  const onCurrent = useCallback((key: string) => {
    const i = keys.indexOf(key);
    if (i >= 0) setPageIdx(i);
  }, [keys]);

  const zoomBy = useCallback((k: number) => setZoom((z) => Math.max(MIN_Z, Math.min(MAX_Z, Math.round(z * k * 100) / 100))), []);
  const fitWidth = useCallback(() => {
    const f = view.current?.fitZoom() ?? 1;
    setFit(f);
    setZoom(f);
  }, []);

  const toggleFocus = useCallback(async () => {
    if (focus) {
      setFocus(false);
      if (isFullscreen()) await exitFullscreen();
      return;
    }
    setFocus(true);
    if (fullscreenSupported()) await enterFullscreen({ lockEsc: false });
  }, [focus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") goPage(pageIdx + 1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") goPage(pageIdx - 1);
      else if (e.key === "+" || e.key === "=") zoomBy(1.2);
      else if (e.key === "-") zoomBy(1 / 1.2);
      else if (e.key === "0") fitWidth();
      else if (e.key === "f" || e.key === "F") void toggleFocus();
      else if (e.key === "Escape" && focus && !isFullscreen()) setFocus(false);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goPage, pageIdx, zoomBy, fitWidth, toggleFocus, focus]);

  const sibIdx = siblings.findIndex((s) => s.id === currentId);
  const zoomPct = Math.round((zoom / (fit || 1)) * 100);

  return (
    <main className="fixed inset-0 flex flex-col bg-[#E9E9EC]">
      {!focus ? (
        <header className="shrink-0 border-b border-[#E2E2E2] bg-white pt-[env(safe-area-inset-top)]">
          <div className="flex h-14 items-center gap-1 px-1 sm:px-2">
            <button type="button" onClick={onBack} aria-label="뒤로" className="flex h-11 w-11 flex-none items-center justify-center">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <div className="min-w-0 flex-1">
              <p className="m-0 truncate text-[16px] font-semibold leading-tight">{title}</p>
              {subtitle ? <p className="m-0 truncate text-[12px] text-[#5C5C5C]">{subtitle}</p> : null}
            </div>
            {actions}
          </div>
          {siblings.length > 1 ? (
            <nav aria-label="같은 수업의 다른 자료" className="flex gap-2 overflow-x-auto px-3 pb-2">
              {siblings.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  aria-current={s.id === currentId ? "page" : undefined}
                  onClick={() => s.id !== currentId && onPick?.(s.id)}
                  className={`h-9 flex-none whitespace-nowrap rounded-full border px-3 text-[13px] ${s.id === currentId ? "border-black bg-black font-semibold text-white" : "border-[#D6D6D6] bg-white text-[#2A2A2A]"}`}
                >
                  {i + 1}. {s.label}
                </button>
              ))}
            </nav>
          ) : null}
        </header>
      ) : null}

      {/* 보기 전용: 길게 누르기·오른쪽 클릭 메뉴(이미지 저장)를 끄고 글자 선택도 막아요. */}
      <div className="relative min-h-0 flex-1 select-none [-webkit-touch-callout:none]" onContextMenu={(e) => e.preventDefault()}>
        {error ? <p className="p-6 text-[16px]">{error}</p> : null}
        {data ? (
          <BoardView ref={view} base={data.base} layout={layout} inks={pages} tool={null} zoom={zoom} onZoom={setZoom} onCurrent={onCurrent} />
        ) : !error ? (
          <p className="p-6 text-[15px] text-[#4A4A4A]">불러오는 중…</p>
        ) : null}

        {data && total ? (
          <div
            role="toolbar"
            aria-label="자료 보기 도구"
            className="absolute inset-x-0 bottom-0 flex justify-center px-3 pb-[max(12px,env(safe-area-inset-bottom))]"
          >
            <div className="flex items-center gap-[2px] rounded-full bg-white/95 px-1 py-1 shadow-[0_2px_12px_rgba(0,0,0,0.16)]">
              <ToolButton label="이전 쪽" onClick={() => goPage(pageIdx - 1)} disabled={pageIdx <= 0}>
                <path d="M15 5l-7 7 7 7" />
              </ToolButton>
              <span className="min-w-[56px] text-center text-[14px] font-semibold tabular-nums" aria-live="polite">
                {pageIdx + 1} / {total}
              </span>
              <ToolButton label="다음 쪽" onClick={() => goPage(pageIdx + 1)} disabled={pageIdx >= total - 1}>
                <path d="M9 5l7 7-7 7" />
              </ToolButton>
              <span className="mx-1 h-6 w-px bg-[#E2E2E2]" aria-hidden="true" />
              <ToolButton label="축소" onClick={() => zoomBy(1 / 1.2)} disabled={zoom <= MIN_Z}>
                <path d="M6 12h12" />
              </ToolButton>
              <button type="button" onClick={fitWidth} aria-label="화면 폭에 맞추기" className="h-11 min-w-[52px] rounded-full text-[13px] tabular-nums">
                {zoomPct}%
              </button>
              <ToolButton label="확대" onClick={() => zoomBy(1.2)} disabled={zoom >= MAX_Z}>
                <path d="M12 6v12M6 12h12" />
              </ToolButton>
              <span className="mx-1 h-6 w-px bg-[#E2E2E2]" aria-hidden="true" />
              <ToolButton label={focus ? "전체 화면 끝내기" : "전체 화면"} onClick={() => void toggleFocus()}>
                {focus ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /> : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
              </ToolButton>
            </div>
          </div>
        ) : null}

        {focus && sibIdx >= 0 && siblings.length > 1 ? (
          <p className="pointer-events-none absolute left-3 top-[max(12px,env(safe-area-inset-top))] m-0 rounded-full bg-black/60 px-3 py-1 text-[12px] text-white">
            {title}
          </p>
        ) : null}
      </div>
    </main>
  );
}

function ToolButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-30">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}
