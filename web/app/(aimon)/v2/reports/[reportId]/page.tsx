"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { v2, type Report } from "@/lib/v2/api";
import { useStudentSession } from "@/lib/v2/session";
import { ReportView } from "@/components/v2/report-view";

export default function V2StudentReportPage() {
  const params = useParams<{ reportId: string }>();
  const student = useStudentSession();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!student) return;
    v2.report(student.id, Number(params.reportId))
      .then(setReport)
      .catch((e) => setError(e instanceof Error ? e.message : "리포트를 불러오지 못했어요."));
  }, [student, params.reportId]);

  if (!student) return null;
  return (
    <main className="mx-auto min-h-screen max-w-[480px] pb-16">
      <header className="flex items-center px-2 pt-2">
        <Link href="/v2/reports" aria-label="뒤로" className="flex h-11 w-11 items-center justify-center">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </Link>
      </header>
      <div className="px-5 pt-3">
        {error ? <p className="text-[15px] text-[#B33F00]">{error}</p> : null}
        {report ? <ReportView report={report} audience="student" /> : null}
      </div>
    </main>
  );
}
