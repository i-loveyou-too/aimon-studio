"use client";

import { useEffect, useState } from "react";
import type { StudentPick } from "@/lib/v2/api";
import { Composer } from "@/components/v2/composer";

export const ASSISTANT_OPEN = "v2-assistant-open";
export const ASSIGNMENTS_CHANGED = "v2-assignments-changed";

/**
 * AIMON에게 맡기기 (⌘J): the same one box from any screen. 과제 등록·수정은 여기서 끝나고,
 * 수업 일정·기록·모의고사 결과는 맞는 화면으로 안내해요 (쓴 글은 그대로).
 */
export function AssistantSheet({ students, studentId }: { students: StudentPick[]; studentId: number | null }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape") setOpen(false);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(ASSISTANT_OPEN, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(ASSISTANT_OPEN, onOpen);
    };
  }, []);

  if (!open) return null;
  const who = students.find((s) => s.id === studentId);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 md:items-start md:justify-end" onClick={() => setOpen(false)}>
      <div
        role="dialog"
        aria-label="AIMON에게 맡기기"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full flex-col gap-4 overflow-y-auto rounded-t-2xl bg-[#FBFAF6] p-5 md:h-full md:max-h-none md:w-[min(640px,100vw)] md:rounded-none md:p-7"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="m-0 text-[20px] font-bold tracking-[-0.02em]">AIMON에게 맡기기</h2>
            <p className="m-0 text-[14px] leading-[1.6] text-[#5E5B52]">
              {who ? `${who.name} 과제를 내거나 고칠 수 있어요. 다른 학생은 이름을 같이 쓰세요.` : "과제를 내거나 고칠 때 학생 이름을 같이 쓰세요."} 수업 일정·수업 기록·모의고사 결과는 맞는 화면으로 안내해 드려요.
            </p>
          </div>
          <button type="button" onClick={() => setOpen(false)} aria-label="닫기" className="-mr-2 flex h-10 w-10 flex-none items-center justify-center rounded-full text-[22px] hover:bg-[#EDEAE0]">
            ×
          </button>
        </div>
        <Composer studentId={studentId} students={students} autoFocus onChanged={() => window.dispatchEvent(new Event(ASSIGNMENTS_CHANGED))} />
      </div>
    </div>
  );
}
