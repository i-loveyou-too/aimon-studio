"use client";

import { useParams } from "next/navigation";
import { ClassApp } from "@/components/class/class-app";

export default function ClassPage() {
  const params = useParams<{ sessionId: string }>();
  const id = Number(params.sessionId);
  if (!Number.isFinite(id) || id <= 0) {
    return <main className="flex min-h-screen items-center justify-center text-[16px]">수업을 찾을 수 없어요.</main>;
  }
  return <ClassApp sessionId={id} />;
}
