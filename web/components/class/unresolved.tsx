"use client";

/** 미해결 문제: 북마크가 아니라 다음 수업까지 이어지는 진도. 누르면 그 자료·페이지·배율로, 기존 필기 그대로. */
import { useState } from "react";
import type { Unresolved } from "@/lib/class/api";
import { HandBox } from "@/components/v2/hand";

export function UnresolvedPanel({
  items,
  onGo,
  onResolve,
  onReopen,
  onClose,
  readOnly,
}: {
  items: Unresolved[];
  onGo: (u: Unresolved) => void;
  onResolve: (u: Unresolved) => void;
  onReopen: (u: Unresolved) => void;
  onClose: () => void;
  readOnly?: boolean;
}) {
  const open = items.filter((u) => !u.resolved);
  const done = items.filter((u) => u.resolved);
  return (
    <div role="dialog" aria-label="미해결 문제" className="pointer-events-auto absolute right-3 top-[60px] z-40 flex max-h-[70vh] w-[min(360px,92vw)] flex-col rounded-2xl border border-[#E2E2E2] bg-white shadow-[0_10px_30px_rgba(0,0,0,.16)]">
      <div className="flex items-center justify-between px-4 py-3">
        <h2 className="m-0 text-[16px] font-bold">
          미해결 문제 <span className="text-[#D63A1E]">{open.length}문항</span>
        </h2>
        <button type="button" onClick={onClose} aria-label="닫기" className="h-9 w-9 rounded-lg hover:bg-[#F2F2F2]">
          ✕
        </button>
      </div>
      <ul className="m-0 flex-1 list-none overflow-y-auto px-2 pb-3">
        {open.length === 0 ? <li className="px-2 py-3 text-[14px] text-[#6A6A6A]">남은 미해결 문제가 없어요.</li> : null}
        {open.map((u) => (
          <li key={u.id} className="flex items-start gap-2 rounded-xl px-2 py-2 hover:bg-[#FAFAFA]">
            <HandBox state="attention" size={22} className="mt-[1px] flex-none" />
            <span className="min-w-0 flex-1">
            <button type="button" onClick={() => onGo(u)} className="block w-full text-left">
              <span className="block text-[15px] font-semibold">{u.board_title}</span>
              <span className="block text-[13px] text-[#5C5C5C]">
                {u.question_no ? `${u.question_no}번 · ` : ""}
                {u.page_label}
                {u.opened_this_session ? " · 오늘 표시" : ""}
              </span>
              {u.memo ? <span className="mt-1 block text-[14px] text-[#D63A1E]">{u.memo}</span> : null}
            </button>
            {!readOnly ? (
              <button type="button" onClick={() => onResolve(u)} className="mt-1 h-8 px-0 text-[13px] font-semibold underline underline-offset-4">
                해결 완료
              </button>
            ) : null}
            </span>
          </li>
        ))}
        {done.length ? (
          <li className="mt-2 border-t border-[#EEE] px-2 pt-2 text-[13px] font-semibold text-[#8A8A8A]">오늘 해결한 문제 (기록은 남아요)</li>
        ) : null}
        {done.map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-2 px-2 py-1 text-[14px] text-[#6A6A6A]">
            <HandBox state="checked" size={20} className="flex-none" />
            <span className="min-w-0 flex-1">
              {u.board_title} {u.question_no ? `${u.question_no}번` : u.page_label}
            </span>
            {!readOnly ? (
              <button type="button" onClick={() => onReopen(u)} className="h-7 rounded-md px-2 text-[12px] hover:bg-[#F2F2F2]">
                되돌리기
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MarkDialog({ pageLabel, onSave, onClose }: { pageLabel: string; onSave: (q: string, memo: string) => Promise<void>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div role="dialog" aria-modal="true" aria-label="미해결 표시" className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await onSave(q, memo);
          } catch (x) {
            setError(x instanceof Error ? x.message : "저장하지 못했어요.");
            setBusy(false);
          }
        }}
        className="flex w-[min(400px,100%)] flex-col gap-3 rounded-2xl bg-white p-5 shadow-xl"
      >
        <h2 className="m-0 text-[18px] font-bold">미해결로 남기기</h2>
        <p className="m-0 text-[14px] text-[#5C5C5C]">{pageLabel} · 다음 수업 자료에 자동으로 들어가요.</p>
        <label className="flex flex-col gap-1 text-[14px]">
          문항 번호 (선택)
          <input autoFocus inputMode="numeric" value={q} onChange={(e) => setQ(e.target.value)} placeholder="예: 15" className="h-11 rounded-lg border border-[#DADADA] px-3 text-[16px]" />
        </label>
        <label className="flex flex-col gap-1 text-[14px]">
          중단 사유·메모 (선택)
          <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="예: 접선 조건 다시 확인" className="h-11 rounded-lg border border-[#DADADA] px-3 text-[16px]" />
        </label>
        {error ? <p className="m-0 text-[14px] text-[#B33F00]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-11 rounded-xl px-4 text-[15px] hover:bg-[#F2F2F2]">
            취소
          </button>
          <button type="submit" disabled={busy} className="h-11 rounded-xl bg-[#9A3412] px-5 text-[15px] font-semibold text-white disabled:opacity-50">
            미해결로 남기기
          </button>
        </div>
      </form>
    </div>
  );
}
