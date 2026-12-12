"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { v2, type ParentHome, type Report } from "@/lib/v2/api";
import { longDateTime, periodText } from "@/lib/v2/format";
import { AimonLogo } from "@/components/v2/logo";
import { HandStar } from "@/components/v2/hand";
import { ReportView } from "@/components/v2/report-view";

/** Parents open this from a private link — no login. Only published reports appear. */
export default function V2ParentPage() {
  const { token } = useParams<{ token: string }>();
  const [home, setHome] = useState<ParentHome | null>(null);
  const [latest, setLatest] = useState<Report | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    v2.parentHome(token)
      .then(async (h) => {
        setHome(h);
        if (h.reports[0]) setLatest(await v2.parentReport(token, h.reports[0].id));
      })
      .catch((e) => setError(e instanceof Error ? e.message : "열지 못했어요."));
  }, [token]);

  if (error) {
    return (
      <main className="mx-auto min-h-screen max-w-[560px] px-5 pt-8">
        <AimonLogo />
        <p className="mt-16 text-[17px] leading-[1.6]">{error}</p>
      </main>
    );
  }
  if (!home) return null;

  const older = home.reports.slice(1);
  return (
    <main className="mx-auto min-h-screen max-w-[560px] px-5 pb-20 pt-6">
      <AimonLogo />
      <section className="mt-8 flex flex-col gap-3 border-b-8 border-[#F4F4F4] pb-7">
        <p className="m-0 text-[15px] text-[#4A4A4A]">상승수학 림쌤 학습 리포트</p>
        <h1 className="m-0 text-[26px] font-bold leading-[1.4] tracking-[-0.035em]">{home.student_name} 학생 학부모님, 안녕하세요</h1>
        <dl className="m-0 mt-2 flex flex-col gap-2 text-[15px]">
          {home.next_lesson ? (
            <div className="flex gap-3">
              <dt className="w-[96px] flex-none text-[#5C5C5C]">다음 수업</dt>
              <dd className="m-0">
                {longDateTime(home.next_lesson.starts_at)}, {home.next_lesson.title}
              </dd>
            </div>
          ) : null}
          {home.next_exam ? (
            <div className="flex gap-3">
              <dt className="w-[96px] flex-none text-[#5C5C5C]">다가오는 시험</dt>
              <dd className="m-0 flex items-center gap-[6px]">
                <HandStar size={18} rotate={-8} />
                {home.next_exam.title}까지 {home.next_exam.days_left}일
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      <div className="pt-8">
        {latest ? (
          <ReportView report={latest} audience="parent" />
        ) : (
          <p className="text-[16px] leading-[1.6] text-[#4A4A4A]">아직 받은 리포트가 없어요. 림쌤이 리포트를 보내면 이 링크에서 바로 볼 수 있어요.</p>
        )}
      </div>

      {older.length ? (
        <section className="mt-12 flex flex-col gap-2">
          <h2 className="m-0 text-[19px] font-bold tracking-[-0.02em]">지난 리포트</h2>
          <ul className="m-0 list-none border-t border-[#E6E6E6] p-0">
            {older.map((r) => (
              <li key={r.id} className="border-b border-[#EFEFEF]">
                <Link href={`/v2/parent/${token}/r/${r.id}`} className="flex min-h-[60px] items-center justify-between py-3">
                  <span className="flex flex-col gap-1">
                    <span className="text-[16px] font-semibold">{r.title}</span>
                    <span className="text-[14px] text-[#4A4A4A]">{periodText(r.period_start, r.period_end)}</span>
                  </span>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#6E6E6E" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
