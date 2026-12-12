"use client";

/**
 * 떠 있는 도구 막대 한 줄: 펜 · 형광펜 · 지우개 · 실행 취소 · 다시 실행 · ⋯
 * 색·굵기는 쓰고 있는 도구를 한 번 더 누르면 바로 펼쳐져요 (메뉴를 여러 번 누르지 않게).
 * 도형·텍스트·이동·페이지 추가·미해결은 ⋯ 안에 한 단계.
 */
import { useEffect, useRef, useState } from "react";
import { HL_COLORS, HL_WIDTHS, PEN_COLORS, PEN_WIDTHS } from "@/lib/class/ink";
import type { Tool, ToolKind } from "./board-view";

type MoreAction = { id: string; label: string; hint?: string; onClick: () => void; disabled?: boolean };

const ICON: Record<string, React.ReactNode> = {
  pen: <path d="M4 20l4-1 11-11-3-3L5 16l-1 4zM14 6l3 3" />,
  hl: <path d="M5 19h6M9 15l-2 2 2 2 2-2M9 15l8-8 3 3-8 8-3-3z" />,
  eraser: <path d="M8 20h12M5 15l8-8 6 6-6 6H9l-4-4z" />,
  undo: <path d="M9 7L4 12l5 5M4 12h11a5 5 0 010 10h-2" />,
  redo: <path d="M15 7l5 5-5 5M20 12H9a5 5 0 000 10h2" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </>
  ),
  line: <path d="M5 19L19 5" />,
  arrow: <path d="M5 19L19 5M11 5h8v8" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  circle: <circle cx="12" cy="12" r="8" />,
  text: <path d="M5 6h14M12 6v13M9 19h6" />,
  pan: <path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />,
  select: <path d="M5 3l14 10-7 1-3 7-4-18z" />,
};

function Icon({ name }: { name: string }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON[name]}
    </svg>
  );
}

const LABEL: Record<ToolKind, string> = {
  pen: "펜 (P)",
  hl: "형광펜 (H)",
  eraser: "지우개 (E)",
  line: "직선",
  arrow: "화살표",
  rect: "사각형",
  circle: "원",
  text: "텍스트 (T)",
  pan: "화면 이동 (V)",
  select: "스티커 선택·이동",
};

export function Toolbar({
  tool,
  setTool,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  more,
}: {
  tool: Tool;
  setTool: (t: Tool) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  more: MoreAction[];
}) {
  const [open, setOpen] = useState<"pen" | "hl" | "more" | null>(null);
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(null);
    };
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [open]);

  function pick(kind: ToolKind) {
    if (tool.kind === kind && (kind === "pen" || kind === "hl")) setOpen(open === kind ? null : kind);
    else {
      setTool({ ...tool, kind });
      setOpen(null);
    }
  }

  const shape = ["line", "arrow", "rect", "circle", "text", "select", "pan"].includes(tool.kind) ? tool.kind : null;
  const btn = (active: boolean) =>
    `relative flex h-12 w-12 items-center justify-center rounded-xl ${active ? "bg-[#111] text-white" : "text-[#222] hover:bg-[#F0F0F0]"} disabled:opacity-30`;

  return (
    <div ref={box} className="pointer-events-auto relative flex items-center gap-1 rounded-2xl border border-[#E2E2E2] bg-white/95 p-1 shadow-[0_6px_24px_rgba(0,0,0,.14)] backdrop-blur">
      <button type="button" aria-label={LABEL.pen} title={LABEL.pen} aria-pressed={tool.kind === "pen"} onClick={() => pick("pen")} className={btn(tool.kind === "pen")}>
        <Icon name="pen" />
        <span className="absolute bottom-[6px] right-[6px] h-[7px] w-[7px] rounded-full ring-1 ring-white" style={{ background: tool.color }} />
      </button>
      <button type="button" aria-label={LABEL.hl} title={LABEL.hl} aria-pressed={tool.kind === "hl"} onClick={() => pick("hl")} className={btn(tool.kind === "hl")}>
        <Icon name="hl" />
        <span className="absolute bottom-[6px] right-[6px] h-[7px] w-[7px] rounded-full ring-1 ring-white" style={{ background: tool.hlColor }} />
      </button>
      <button type="button" aria-label={LABEL.eraser} title={LABEL.eraser} aria-pressed={tool.kind === "eraser"} onClick={() => pick("eraser")} className={btn(tool.kind === "eraser")}>
        <Icon name="eraser" />
      </button>
      {shape ? (
        <button type="button" aria-label={LABEL[shape as ToolKind]} title={LABEL[shape as ToolKind]} aria-pressed className={btn(true)} onClick={() => setOpen(open === "more" ? null : "more")}>
          <Icon name={shape} />
        </button>
      ) : null}
      <span className="mx-1 h-7 w-px bg-[#E4E4E4]" aria-hidden="true" />
      <button type="button" aria-label="실행 취소 (⌘Z)" title="실행 취소 (⌘Z)" onClick={onUndo} disabled={!canUndo} className={btn(false)}>
        <Icon name="undo" />
      </button>
      <button type="button" aria-label="다시 실행 (⇧⌘Z)" title="다시 실행 (⇧⌘Z)" onClick={onRedo} disabled={!canRedo} className={btn(false)}>
        <Icon name="redo" />
      </button>
      <button type="button" aria-label="더 보기" title="도형 · 텍스트 · 페이지" aria-expanded={open === "more"} onClick={() => setOpen(open === "more" ? null : "more")} className={btn(open === "more")}>
        <Icon name="more" />
      </button>

      {open === "pen" || open === "hl" ? (
        <div role="dialog" aria-label={open === "pen" ? "펜 색과 굵기" : "형광펜 색과 굵기"} className="absolute bottom-[60px] left-0 flex flex-col gap-3 rounded-2xl border border-[#E2E2E2] bg-white p-3 shadow-[0_6px_24px_rgba(0,0,0,.14)]">
          <div className="flex max-w-[320px] flex-wrap gap-2">
            {(open === "pen" ? PEN_COLORS : HL_COLORS).map((c) => {
              const on = open === "pen" ? tool.color === c : tool.hlColor === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-label={`색 ${c}`}
                  aria-pressed={on}
                  onClick={() => setTool(open === "pen" ? { ...tool, color: c } : { ...tool, hlColor: c })}
                  className={`h-9 w-9 rounded-full ${on ? "ring-2 ring-[#111] ring-offset-2" : "ring-1 ring-[#ddd]"}`}
                  style={{ background: c }}
                />
              );
            })}
          </div>
          <label className="flex items-center gap-2 text-[12px] text-[#555]">사용자 색상 <input type="color" value={open === "pen" ? tool.color : tool.hlColor} onChange={(e) => setTool(open === "pen" ? { ...tool, color: e.target.value } : { ...tool, hlColor: e.target.value })} className="h-8 w-10" /></label>
          <div className="flex gap-2">
            {(open === "pen" ? PEN_WIDTHS : HL_WIDTHS).map((w, i) => {
              const on = open === "pen" ? tool.width === w : tool.hlWidth === w;
              return (
                <button
                  key={w}
                  type="button"
                  aria-label={open === "pen" ? `${[0.28, 0.38, 0.5, 0.7, 1][i]}mm` : ["가늘게", "보통", "굵게"][i]}
                  aria-pressed={on}
                  onClick={() => setTool(open === "pen" ? { ...tool, width: w } : { ...tool, hlWidth: w })}
                  className={`flex h-9 w-12 items-center justify-center rounded-lg ${on ? "bg-[#111]" : "bg-[#F2F2F2]"}`}
                >
                  <span className="block w-7 rounded-full" style={{ height: Math.max(2, (open === "pen" ? w * 1.6 : w / 3)), background: on ? "#fff" : open === "pen" ? tool.color : tool.hlColor }} />
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {open === "more" ? (
        <div role="menu" aria-label="도형 · 텍스트 · 페이지" className="absolute bottom-[60px] right-0 w-[260px] rounded-2xl border border-[#E2E2E2] bg-white p-2 shadow-[0_6px_24px_rgba(0,0,0,.14)]">
          <div className="grid grid-cols-6 gap-1 border-b border-[#EEE] pb-2">
            {(["line", "arrow", "rect", "circle", "text", "select", "pan"] as ToolKind[]).map((k) => (
              <button
                key={k}
                type="button"
                role="menuitemradio"
                aria-checked={tool.kind === k}
                aria-label={LABEL[k]}
                title={LABEL[k]}
                onClick={() => {
                  setTool({ ...tool, kind: k });
                  setOpen(null);
                }}
                className={`flex h-10 items-center justify-center rounded-lg ${tool.kind === k ? "bg-[#111] text-white" : "hover:bg-[#F0F0F0]"}`}
              >
                <Icon name={k} />
              </button>
            ))}
          </div>
          <div className="flex flex-col pt-1">
            {more.map((m) => (
              <button
                key={m.id}
                type="button"
                role="menuitem"
                disabled={m.disabled}
                onClick={() => {
                  setOpen(null);
                  m.onClick();
                }}
                className="flex min-h-[42px] items-center justify-between rounded-lg px-3 text-left text-[15px] hover:bg-[#F4F4F4] disabled:opacity-40"
              >
                <span>{m.label}</span>
                {m.hint ? <span className="text-[12px] text-[#8A8A8A]">{m.hint}</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
