"use client";

import { Suspense } from "react";
import { ExamDatesBoard } from "@/components/v2/boards/exam-dates-board";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ExamDatesBoard />
    </Suspense>
  );
}
