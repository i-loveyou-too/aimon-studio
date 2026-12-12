"use client";

import { Suspense } from "react";
import { ReportsBoard } from "@/components/v2/boards/reports-board";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <ReportsBoard />
    </Suspense>
  );
}
