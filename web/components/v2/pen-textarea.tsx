"use client";

import { useRef } from "react";

/**
 * Textarea with two pen tools. Select words, then press 형광펜 or 빨간 줄;
 * the words are wrapped in ==…== or ~~…~~, which the student sees as pen marks.
 */
export function PenTextarea({
  id,
  value,
  onChange,
  rows = 3,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  placeholder?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  const wrap = (mark: "==" | "~~") => {
    const el = ref.current;
    if (!el) return;
    let { selectionStart: a, selectionEnd: b } = el;
    // Keep spaces outside the mark so "==word ==" never happens.
    while (a < b && /\s/.test(value[a])) a += 1;
    while (b > a && /\s/.test(value[b - 1])) b -= 1;
    if (a === b) {
      el.focus();
      return;
    }
    const next = value.slice(0, a) + mark + value.slice(a, b) + mark + value.slice(b);
    onChange(next);
    // The tool buttons keep focus in the textarea; only move the caret if it is still there.
    requestAnimationFrame(() => {
      if (document.activeElement === el) el.setSelectionRange(b + 4, b + 4);
    });
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-[10px] border border-[#DADADA] focus-within:border-black">
      <textarea
        ref={ref}
        id={id}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="resize-y border-0 p-3 text-[15px] leading-[1.6] outline-none"
      />
      <div className="flex items-center gap-1 border-t border-[#EFEFEF] bg-[#FAFAFA] px-2 py-1">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => wrap("==")}
          className="flex h-8 items-center gap-[6px] rounded-md px-2 text-[13px] hover:bg-[#F0F0F0]"
        >
          <span className="v2-hl font-semibold">가</span>형광펜
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => wrap("~~")}
          className="flex h-8 items-center gap-[6px] rounded-md px-2 text-[13px] hover:bg-[#F0F0F0]"
        >
          <span className="font-semibold line-through decoration-[#E0560F] decoration-2">가</span>빨간 줄
        </button>
        <span className="ml-auto pr-1 text-[12px] text-[#6E6E6E]">글자를 고른 뒤 눌러요</span>
      </div>
    </div>
  );
}
