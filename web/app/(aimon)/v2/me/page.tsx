"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { clearStudent } from "@/lib/storage";
import { dday as ddayApi, textbooks, type Dday, type DdayMode, type StudentTextbook } from "@/lib/v2/api";
import { useStudentSession } from "@/lib/v2/session";
import { StudentNav } from "@/components/v2/student-nav";
import { ModePicker } from "@/components/v2/dday-card";

export default function V2MePage() {
  const router = useRouter();
  const student = useStudentSession();
  const [dday, setDday] = useState<Dday | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [books, setBooks] = useState<StudentTextbook[]>([]);

  useEffect(() => {
    if (!student) return;
    ddayApi.get(student.id).then(setDday).catch(() => setDday(null));
    textbooks.mine(student.id).then(setBooks).catch(() => setBooks([]));
  }, [student]);

  if (!student) return null;

  const pick = async (m: DdayMode) => {
    setBusy(true);
    setSaved("");
    try {
      setDday(await ddayApi.setMode(student.id, m));
      setSaved(m === "hide" ? "홈에서 D-DAY를 숨겼어요." : "홈 D-DAY를 바꿨어요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto min-h-screen max-w-[480px] px-5 pb-28 pt-8">
      <h1 className="text-[26px] font-bold tracking-[-0.035em]">{student.name}</h1>
      <p className="mt-1 text-[15px] text-[#4A4A4A]">{student.grade}</p>

      {dday ? (
        <section className="mt-8 flex flex-col gap-3" aria-labelledby="dday-setting">
          <h2 id="dday-setting" className="m-0 text-[17px] font-bold">
            홈 D-DAY
          </h2>
          <ModePicker mode={dday.mode} busy={busy} onPick={pick} />
          <p className="m-0 min-h-[22px] text-[14px] text-[#4A4A4A]" aria-live="polite">
            {saved || "시험일은 림쌤이 넣어 줘요. 여기서는 보는 방법만 골라요."}
          </p>
        </section>
      ) : null}

      {books.length ? (
        <section className="mt-8 flex flex-col gap-2" aria-labelledby="my-books">
          <h2 id="my-books" className="m-0 text-[17px] font-bold">
            내 교재
          </h2>
          <ul className="m-0 list-none border-t border-[#EFEFEF] p-0">
            {books.map((b) => (
              <li key={b.link_id} className="flex flex-col gap-[3px] border-b border-[#EFEFEF] py-3">
                <span className="flex items-baseline gap-2">
                  <span className="text-[12px] font-semibold text-[#5C5C5C]">{b.role === "main" ? "주교재" : "부교재"}</span>
                  <span className="text-[16px] font-semibold">{b.textbook.title}</span>
                </span>
                {b.last ? (
                  <span className="text-[14px] text-[#4A4A4A]">
                    마지막 과제 {[b.last.unit, b.last.page_to ? `${b.last.page_to}쪽까지` : null, b.last.problems].filter(Boolean).join(", ")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ul className="mt-6 border-t border-[#EFEFEF]">
        <li className="border-b border-[#EFEFEF]">
          <Link href="/student" className="flex min-h-[56px] items-center text-[16px]">
            이전 화면(진도표) 보기
          </Link>
        </li>
        <li className="border-b border-[#EFEFEF]">
          <button
            type="button"
            onClick={() => {
              clearStudent();
              router.replace("/v2/login");
            }}
            className="flex min-h-[56px] w-full items-center text-left text-[16px] text-[#B33F00]"
          >
            로그아웃
          </button>
        </li>
      </ul>
      <StudentNav />
    </main>
  );
}
