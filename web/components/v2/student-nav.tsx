"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  {
    href: "/v2",
    label: "홈",
    icon: (
      <>
        <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
        <path d="M3.5 10h17M8 3v4M16 3v4" />
      </>
    ),
  },
  {
    href: "/v2/assignments",
    label: "과제",
    icon: (
      <>
        <path d="M9 6h11M9 12h11M9 18h11" />
        <path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />
      </>
    ),
  },
  {
    href: "/v2/reports",
    label: "성장 기록",
    icon: <path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6" />,
  },
  {
    href: "/v2/me",
    label: "내 정보",
    icon: (
      <>
        <circle cx="12" cy="8.5" r="3.5" />
        <path d="M5 20c1.2-3.4 4-5 7-5s5.8 1.6 7 5" />
      </>
    ),
  },
];

export function StudentNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="하단 메뉴"
      className="fixed inset-x-0 bottom-0 z-20 mx-auto grid max-w-[480px] grid-cols-4 border-t border-[#E6E6E6] bg-white pb-[max(18px,env(safe-area-inset-bottom))] pt-1"
    >
      {ITEMS.map((item) => {
        const on = item.href === "/v2" ? pathname === "/v2" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={on ? "page" : undefined}
            className={`flex flex-col items-center gap-[3px] py-2 text-[12px] ${on ? "font-semibold text-black" : "text-[#5C5C5C]"}`}
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke={on ? "#000" : "#6E6E6E"}
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {item.icon}
            </svg>
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
