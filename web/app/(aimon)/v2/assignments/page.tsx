"use client";

import { useEffect, useState } from "react";
import { v2, type Assignment } from "@/lib/v2/api";
import { useStudentSession } from "@/lib/v2/session";
import { StudentNav } from "@/components/v2/student-nav";
import { SubmitBlock } from "@/components/v2/submit-block";

export default function V2AssignmentsPage() {
  const student = useStudentSession();
  const [items, setItems] = useState<Assignment[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!student) return;
    v2.assignments(student.id)
      .then(setItems)
      .catch((e) => setError(e instanceof Error ? e.message : "과제를 불러오지 못했어요."));
  }, [student]);

  useEffect(() => {
    if (items && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [items]);

  if (!student) return null;
  return (
    <main className="mx-auto min-h-screen max-w-[480px] px-5 pb-28 pt-8">
      <h1 className="m-0 text-[26px] font-bold tracking-[-0.035em]">과제</h1>
      {error ? <p className="mt-4 text-[15px] text-[#B33F00]">{error}</p> : null}
      {items && !items.length ? <p className="mt-6 text-[15px] text-[#4A4A4A]">남은 과제가 없어요. 새 과제가 나오면 여기에 보여요.</p> : null}
      <div className="mt-6 flex flex-col">
        {(items ?? []).map((a) => (
          <div key={a.id} className="border-b border-[#EFEFEF] py-7 first:pt-2">
            {a.lesson_label ? <p className="m-0 mb-2 text-[14px] text-[#5C5C5C]">{a.lesson_label}</p> : null}
            <SubmitBlock a={a} studentId={student.id} onChange={(n) => setItems((xs) => (xs ? xs.map((x) => (x.id === n.id ? n : x)) : xs))} />
          </div>
        ))}
      </div>
      <StudentNav />
    </main>
  );
}
