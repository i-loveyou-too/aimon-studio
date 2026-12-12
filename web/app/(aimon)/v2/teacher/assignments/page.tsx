"use client";

import { Suspense } from "react";
import { AssignmentsBoard } from "@/components/v2/boards/assignments-board";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AssignmentsBoard />
    </Suspense>
  );
}
