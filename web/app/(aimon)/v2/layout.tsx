import type { ReactNode } from "react";
import type { Metadata } from "next";
import "./v2.css";

export const metadata: Metadata = {
  title: "AIMON",
  description: "수업, 과제, 피드백을 한곳에서",
};

export default function V2Layout({ children }: { children: ReactNode }) {
  return <div className="v2-root">{children}</div>;
}
