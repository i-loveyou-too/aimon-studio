"use client";

import { Suspense } from "react";
import { TextbooksBoard } from "@/components/v2/boards/textbooks-board";

export default function Page() {
  return (
    <Suspense fallback={null}>
      <TextbooksBoard />
    </Suspense>
  );
}
