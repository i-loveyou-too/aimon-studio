"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { v2, type Report } from "@/lib/v2/api";
import { ReportView } from "@/components/v2/report-view";

export default function V2ParentReportPage() {
  const { token, reportId } = useParams<{ token: string; reportId: string }>();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    v2.parentReport(token, Number(reportId))
      .then(setReport)
      .catch((e) => setError(e instanceof Error ? e.message : "열지 못했어요."));
  }, [token, reportId]);

  return (
    <main className="mx-auto min-h-screen max-w-[560px] pb-20">
      <header className="flex items-center px-2 pt-2">
        <Link href={`/v2/parent/${token}`} aria-label="처음으로" className="flex h-11 w-11 items-center justify-center">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </Link>
      </header>
      <div className="px-5 pt-3">
        {error ? <p className="text-[16px]">{error}</p> : null}
        {report ? <ReportView report={report} audience="parent" /> : null}
      </div>
    </main>
  );
}
