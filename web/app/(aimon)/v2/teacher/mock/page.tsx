"use client";

import { Suspense } from "react";
import { MockBoard } from "@/components/v2/boards/mock-board";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MockBoard />
    </Suspense>
  );
}
