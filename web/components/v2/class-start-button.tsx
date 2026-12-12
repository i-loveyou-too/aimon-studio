"use client";

import { useState } from "react";
import { classMode } from "@/lib/v2/api";

type Target = { lessonId?: number | null; calendarKey?: string | null; studentId?: number | null };

/**
 * 2.2 CLASS: "수업 시작". Opens the 수업 모드 in its own tab (화면 공유 전용) and leaves this admin screen as it is.
 * The tab is opened during the click so pop-up blockers allow it, then pointed at the session once the server answers.
 */
export function ClassStartButton({
  target,
  className,
  label = "수업 시작",
  sub = "화면 공유용 새 탭",
  disabled,
}: {
  target: Target;
  className?: string;
  label?: string;
  sub?: string | null;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start() {
    setError("");
    setBusy(true);
    const tab = window.open("", "_blank");
    try {
      const body = target.lessonId
        ? { lesson_id: target.lessonId }
        : target.calendarKey
          ? { calendar_key: target.calendarKey }
          : { student_id: target.studentId ?? undefined };
      const r = await classMode.start(body);
      const url = `/v2/class/${r.session_id}`;
      if (tab && !tab.closed) {
        tab.opener = null; // the CLASS tab never reaches back into this admin screen
        tab.location.href = url;
      } else {
        window.open(url, `aimon-class-${r.session_id}`, "noopener");
      }
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : "수업을 시작하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={start}
        disabled={busy || disabled}
        className={
          className ??
          "flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#1F4FD1] px-4 text-[16px] font-semibold text-white disabled:opacity-50"
        }
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M8 21h8M12 17v4M9.5 8.5l5 2.5-5 2.5z" />
        </svg>
        {busy ? "여는 중…" : label}
        {sub ? <span className="font-normal opacity-80">{sub}</span> : null}
      </button>
      {error ? (
        <p role="alert" className="m-0 text-[14px] text-[#B33F00]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
