"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { roster, type StudentPick } from "@/lib/v2/api";
import { tint } from "@/components/v2/calendar/cal-utils";

const PAGES = [
  { label: "캘린더", href: "/v2/teacher", words: "캘린더 시간표 수업 일정 calendar" },
  { label: "학생 목록", href: "/v2/teacher/students", words: "학생 목록 등록 students" },
  { label: "과제 업무함", href: "/v2/teacher/assignments", words: "과제 업무함 숙제 확인 assignments" },
  { label: "수업 기록", href: "/v2/teacher/lessons", words: "수업 기록 피드백 리포트 lessons" },
  { label: "모의고사", href: "/v2/teacher/mock", words: "모의고사 채점 mock" },
  { label: "시험지 자료실", href: "/v2/teacher/mock/exams", words: "시험지 자료실 가져오기 exams" },
  { label: "시험일", href: "/v2/teacher/exam-dates", words: "시험일 디데이 내신 수능" },
  { label: "교재 자료실", href: "/v2/teacher/textbooks", words: "교재 자료실 textbooks" },
  { label: "기간 리포트", href: "/v2/teacher/reports", words: "리포트 학부모 reports" },
];
const TABS: [string, string, string][] = [
  ["calendar", "캘린더", "캘린더 수업 일정"],
  ["assignments", "과제", "과제 숙제"],
  ["mock", "모의고사", "모의고사 성적"],
  ["fixpatch", "FIX/PATCH", "fix patch 픽스 패치"],
  ["lessons", "수업·리포트", "수업 리포트 피드백"],
  ["materials", "수업 자료", "수업 자료 판서 공개 class"],
  ["textbooks", "교재", "교재"],
  ["exams", "시험 일정", "시험 일정"],
  ["reports", "기간 리포트", "리포트"],
  ["info", "기본 정보", "정보 전화 번호"],
];

type Hit = { key: string; label: string; hint: string; href: string; color?: string };

/**
 * ⌘K / Ctrl+K 빠른 이동 (Linear·Notion style). Type a student's name, optionally followed by
 * what you want ("윤지 과제"), and press Enter. Works from every teacher screen.
 */
export function QuickSwitcher() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [students, setStudents] = useState<StudentPick[] | null>(null);
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("v2-quick-open", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("v2-quick-open", onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setCursor(0);
    setTimeout(() => input.current?.focus(), 10);
    if (students === null) roster.picks().then(setStudents).catch(() => setStudents([]));
  }, [open, students]);

  const hits = useMemo<Hit[]>(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out: Hit[] = [];
    for (const s of students ?? []) {
      const nameHit = !words.length || words.some((w) => s.name.includes(w));
      if (!nameHit) continue;
      const rest = words.filter((w) => !s.name.includes(w));
      const tab = rest.length ? TABS.find(([, label, kw]) => rest.every((w) => `${label} ${kw}`.toLowerCase().includes(w))) : null;
      if (rest.length && !tab) continue;
      out.push({
        key: `s${s.id}${tab?.[0] ?? ""}`,
        label: tab ? `${s.name} · ${tab[1]}` : s.name,
        hint: tab ? "학생 화면" : `${s.grade}${s.status === "paused" ? ", 휴원" : ""}`,
        href: `/v2/teacher/students/${s.id}?tab=${tab?.[0] ?? "home"}`,
        color: tint(s.id).bg,
      });
    }
    for (const p of PAGES) {
      if (!words.length || words.every((w) => `${p.label} ${p.words}`.toLowerCase().includes(w))) out.push({ key: p.href, label: p.label, hint: "메뉴", href: p.href });
    }
    return out.slice(0, 12);
  }, [q, students]);

  if (!open) return null;
  const go = (h?: Hit) => {
    if (!h) return;
    setOpen(false);
    router.push(h.href);
  };

  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center bg-black/30 px-4 pt-[12vh]" onClick={() => setOpen(false)}>
      <div role="dialog" aria-label="빠른 이동" onClick={(e) => e.stopPropagation()} className="w-full max-w-[520px] overflow-hidden rounded-2xl bg-white shadow-[0_12px_40px_rgba(0,0,0,0.25)]">
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setCursor((c) => Math.min(c + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setCursor((c) => Math.max(c - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              go(hits[cursor]);
            } else if (e.key === "Escape") setOpen(false);
          }}
          placeholder="학생 이름이나 메뉴 (예: 윤지 과제)"
          aria-label="학생이나 메뉴 찾기"
          className="h-14 w-full border-0 border-b border-[#ECECEC] px-5 text-[17px] outline-none"
        />
        <ul className="m-0 max-h-[50vh] list-none overflow-y-auto p-2" role="listbox">
          {hits.map((h, i) => (
            <li key={h.key} role="option" aria-selected={i === cursor}>
              <button
                type="button"
                onMouseEnter={() => setCursor(i)}
                onClick={() => go(h)}
                className={`flex h-11 w-full items-center justify-between gap-3 rounded-lg px-3 text-left text-[15px] ${i === cursor ? "bg-[#F3F1EA]" : ""}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {h.color ? <span className="h-[10px] w-[10px] flex-none rounded-full" style={{ background: h.color }} /> : <span className="w-[10px]" />}
                  <span className="truncate font-medium">{h.label}</span>
                </span>
                <span className="flex-none text-[13px] text-[#6E6B62]">{h.hint}</span>
              </button>
            </li>
          ))}
          {!hits.length ? <li className="px-3 py-4 text-[15px] text-[#6E6B62]">찾는 학생이나 메뉴가 없어요.</li> : null}
        </ul>
        <p className="m-0 border-t border-[#ECECEC] px-5 py-2 text-[12px] text-[#8A877D]">↑↓ 고르기 · Enter 이동 · Esc 닫기</p>
      </div>
    </div>
  );
}
