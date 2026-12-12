"use client";
// One AIMON screen part as a STUDIO block: /v2/embed/<block>?ws=<channel>. STUDIO pages show it in a frame
// (components/blocks.tsx → AimonBlock) and grow the frame to the height this page reports.
import { use, useEffect, useState } from "react";
import { getStudent, saveAdmin, saveStudent } from "@/lib/storage";
import type { StoredStudent } from "@/lib/types";
import { HomeFocusBlock, TasksBlock, WeekBlock } from "@/components/v2/home-blocks";
import { BoardsByDay } from "@/components/v2/class-boards";

const STUDENT_BLOCKS: Record<string, (p: { student: StoredStudent }) => React.ReactElement> = {
  home_focus: HomeFocusBlock,
  week: WeekBlock,
  tasks: TasksBlock,
  class_boards: ({ student }) => <section className="px-5 pb-5 pt-2"><BoardsByDay studentId={student.id} /></section>,
};
const FULL: Record<string, string> = { student_app: "/v2", teacher_app: "/v2/teacher" };

export default function Embed({ params, searchParams }: { params: Promise<{ block: string }>; searchParams: Promise<{ ws?: string }> }) {
  const { block } = use(params);
  const { ws } = use(searchParams);
  const [student, setStudent] = useState<StoredStudent | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    (async () => {
      let s = getStudent();
      if (ws || !s) {
        const r = await fetch("/api/aimon/enter", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ ws }) });
        const b = await r.json().catch(() => ({}));
        if (!r.ok) { setErr(b?.detail || b?.error?.message || "열 수 없어요."); return; }
        if (b.student) { saveStudent(b.student); s = b.student; }
        if (b.admin) saveAdmin(b.admin);
      }
      if (FULL[block]) { location.replace(FULL[block]); return; }
      if (!s) { setErr("학생 화면 블록이에요. 학생으로 볼 때 내용이 보여요."); return; }
      setStudent(s);
    })();
  }, [block, ws]);

  useEffect(() => {
    const send = () => parent?.postMessage({ aimonEmbed: block, h: document.documentElement.scrollHeight }, location.origin);
    const ro = new ResizeObserver(send);
    ro.observe(document.body);
    send();
    return () => ro.disconnect();
  }, [block, student, err]);

  const B = STUDENT_BLOCKS[block];
  if (!B && !FULL[block]) return <p className="p-5 text-[15px] text-[#4A4A4A]">없는 블록이에요: {block}</p>;
  if (err) return <p className="p-5 text-[15px] text-[#4A4A4A]">{err}</p>;
  if (!student || !B) return null;
  return <main className="mx-auto max-w-[480px]"><B student={student} /></main>;
}
