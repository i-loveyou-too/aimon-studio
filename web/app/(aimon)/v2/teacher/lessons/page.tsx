"use client";

import { Suspense } from "react";
import { LessonsBoard } from "@/components/v2/boards/lessons-board";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <LessonsBoard />
    </Suspense>
  );
}
