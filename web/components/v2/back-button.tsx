"use client";

import { useRouter } from "next/navigation";

/**
 * 뒤로: 온 곳으로 돌아가요 (홈·과제·판서 모아보기·성장 기록 어디서 왔든).
 * 링크로 바로 열어서 돌아갈 곳이 없으면 fallback으로 가요.
 */
export function BackButton({ fallback, label = "뒤로" }: { fallback: string; label?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => (window.history.length > 1 ? router.back() : router.push(fallback))}
      className="flex h-11 w-11 items-center justify-center"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M15 5l-7 7 7 7" />
      </svg>
    </button>
  );
}
