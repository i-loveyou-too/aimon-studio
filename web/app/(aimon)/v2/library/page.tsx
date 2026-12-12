"use client";

/**
 * 예전 "수업 자료실" 주소 (2.3). 판서는 이제 성장 기록 › 판서 모아보기에 있어요.
 * 저장해 둔 링크·홈 화면 바로가기가 끊기지 않게 그쪽으로 보내요. 자료실에는 판서 말고 다른 자료가 없었어요.
 */
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { BOARDS_TAB_HREF } from "@/components/v2/class-boards";

export default function V2LibraryRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace(BOARDS_TAB_HREF);
  }, [router]);
  return null;
}
