import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";

// 화면 공유 중 브라우저 탭에 보이는 이름: 학생 이름도 넣지 않아요.
export const metadata: Metadata = {
  title: "AIMON CLASS",
  robots: { index: false, follow: false },
  // iPad에서 '홈 화면에 추가'로 열면 주소창 없이(standalone) 판서 화면만 보여요.
  appleWebApp: { capable: true, title: "AIMON CLASS", statusBarStyle: "default" },
  other: { "mobile-web-app-capable": "yes" },
};

// 노치·홈 인디케이터 영역까지 판서를 쓰고(safe-area로 버튼 위치 보정),
// Safari가 페이지 전체를 확대하지 않게(판서 확대는 손가락 두 개로 보드 안에서).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

/** CLASS tab: no teacher sidebar, quick switcher (⌘K), assistant (⌘J) or toasts — only the class itself. */
export default function ClassLayout({ children }: { children: ReactNode }) {
  return children;
}
