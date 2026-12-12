"use client";

/**
 * 학생 판서 (2.2 CLASS 공개본) — 성장 기록의 "판서 모아보기"와 수업 화면·수업 리포트가 같이 써요.
 * 공개된 내 판서만 와요 (공개 취소된 것·다른 학생 것은 서버가 안 줘요).
 * 사이트 안 뷰어(/v2/boards/[id])로만 봐요. 내려받기는 없어요 (2026-12-11).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { classBoards, v2, type ClassBoardLesson, type ClassBoardSnapshot, type ClassBoardVersion, type LessonReportListItem } from "@/lib/v2/api";
import type { Ink, LayoutItem } from "@/lib/class/api";
import { pageSizes, visibleLayout } from "@/lib/class/ink";
import { baseInfo, loadBase, type Base } from "@/lib/class/pdf";
import { Thumb } from "@/components/class/page-rail";

type Loaded = { snap: ClassBoardSnapshot; base: Base };
// 같은 판서를 썸네일과 뷰어가 두 번 받지 않게 (페이지를 새로 열면 사라져요)
const cache = new Map<string, Promise<Loaded>>();

export function loadVersion(studentId: number, versionId: number): Promise<Loaded> {
  const key = `${studentId}:${versionId}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const snap = await classBoards.get(studentId, versionId);
      let base: Base = { kind: "none" };
      if (snap.has_base) {
        const res = await fetch(classBoards.baseUrl(studentId, versionId), { credentials: "include" });
        if (!res.ok) throw new Error("판서 원본을 받지 못했어요.");
        base = await loadBase(await res.arrayBuffer(), res.headers.get("content-type") || "application/pdf");
      }
      return { snap, base };
    })();
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/** 뷰어 주소. 같은 수업의 다른 판서로 넘어가고 수업 리포트로 갈 수 있게 수업 번호를 함께 넘겨요. */
export function boardHref(versionId: number, lessonId: number | null): string {
  return `/v2/boards/${versionId}${lessonId ? `?lesson=${lessonId}` : ""}`;
}

/** 성장 기록의 판서 모아보기 탭 주소 (예전 /v2/library도 여기로 와요). */
export const BOARDS_TAB_HREF = "/v2/reports?tab=boards";

/** "2026-12-10" → "12월 10일 (목)" — 올해가 아니면 연도도 붙여요. */
export function lessonDayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const wd = "일월화수목금토"[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const thisYear = Number(new Intl.DateTimeFormat("en-CA", { year: "numeric", timeZone: "Asia/Seoul" }).format(new Date()));
  return `${y !== thisYear ? `${y}년 ` : ""}${m}월 ${d}일 (${wd})`;
}

/** 첫 페이지 썸네일. 화면에 보일 때만 받아요. */
function BoardThumb({ studentId, versionId }: { studentId: number; versionId: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(
      (es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io.disconnect();
        loadVersion(studentId, versionId)
          .then((d) => alive && setData(d))
          .catch(() => alive && setFailed(true));
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [studentId, versionId]);

  const first = useMemo(() => {
    if (!data) return null;
    const vis = visibleLayout(data.snap.snapshot.layout as unknown as LayoutItem[]);
    if (!vis.length) return null;
    const size = pageSizes(vis.slice(0, 1), baseInfo(data.base))[0];
    return { item: vis[0], size, ink: (data.snap.snapshot.pages as unknown as Record<string, Ink>)[vis[0].key] };
  }, [data]);

  return (
    <span ref={ref} className="block overflow-hidden rounded-lg border border-[#E6E6E6] bg-[#F4F4F2]" aria-hidden="true">
      {data && first ? (
        <Thumb base={data.base} item={first.item} size={first.size} ink={first.ink} width={220} />
      ) : (
        <span className="flex aspect-[210/297] items-center justify-center text-[12px] text-[#8A8A8A]">{failed ? "미리보기 없음" : ""}</span>
      )}
    </span>
  );
}

/** 판서 카드: 썸네일 · 제목 · 수업일 · 쪽수. 누르면 뷰어. */
export function BoardCards({ studentId, group }: { studentId: number; group: ClassBoardLesson }) {
  return (
    <ul className="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-5 p-0 sm:grid-cols-3" aria-label={`${group.title} 판서`}>
      {group.versions.map((v: ClassBoardVersion) => (
        <li key={v.id} className="min-w-0">
          <Link href={boardHref(v.id, group.lesson_id)} className="flex flex-col gap-2">
            <BoardThumb studentId={studentId} versionId={v.id} />
            <span className="flex min-w-0 flex-col gap-[2px]">
              <span className="line-clamp-2 text-[15px] font-semibold leading-[1.35]">{v.title}</span>
              <span className="text-[13px] text-[#5C5C5C]">
                {[group.date ? lessonDayLabel(group.date) : null, `${v.page_count}쪽`].filter(Boolean).join(" · ")}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** 성장 기록 › 판서 모아보기: 수업 날짜별, 최신순. 그날 수업 리포트가 있으면 바로 가요. */
export function BoardsByDay({ studentId }: { studentId: number }) {
  const [groups, setGroups] = useState<ClassBoardLesson[] | null>(null);
  const [reports, setReports] = useState<LessonReportListItem[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    classBoards
      .list(studentId)
      .then(setGroups)
      .catch((e) => {
        setGroups([]);
        setError(e instanceof Error ? e.message : "판서를 불러오지 못했어요.");
      });
    v2.lessonReports(studentId).then(setReports).catch(() => setReports([])); // 링크는 덤이에요
  }, [studentId]);

  const days = useMemo(() => {
    const out: { date: string; lessons: ClassBoardLesson[] }[] = [];
    for (const g of groups ?? []) {
      const date = g.date ?? "";
      const last = out[out.length - 1];
      if (last && last.date === date) last.lessons.push(g);
      else out.push({ date, lessons: [g] });
    }
    return out;
  }, [groups]);
  const reportOf = useMemo(() => new Set(reports.map((r) => r.lesson_id)), [reports]);

  if (groups === null) return <p className="py-4 text-[15px] text-[#6E6B62]">판서를 불러오고 있어요.</p>;
  return (
    <>
      {error ? <p className="py-2 text-[15px] text-[#B33F00]">{error}</p> : null}
      {!days.length && !error ? (
        <p className="py-4 text-[15px] leading-[1.6] text-[#4A4A4A]">아직 받은 판서가 없어요. 수업이 끝나고 림쌤이 판서를 공개하면 수업 날짜별로 여기에 쌓여요.</p>
      ) : null}
      <div className="flex flex-col gap-9">
        {days.map((day) => (
          <section key={day.date} aria-labelledby={`day-${day.date}`}>
            <h2 id={`day-${day.date}`} className="m-0 border-b border-[#E6E6E6] pb-2 text-[17px] font-bold tracking-[-0.02em]">
              {day.date ? `${lessonDayLabel(day.date)} 수업` : "수업 판서"}
            </h2>
            <div className="flex flex-col gap-5 pt-1">
              {day.lessons.map((g) => (
                <div key={`${g.lesson_id ?? "s"}-${g.title}`}>
                  <div className="flex min-h-11 items-center justify-between gap-3">
                    <p className="m-0 min-w-0 truncate text-[14px] text-[#4A4A4A]">{g.title}</p>
                    {g.lesson_id && reportOf.has(g.lesson_id) ? (
                      <Link href={`/v2/lesson-reports/${g.lesson_id}`} className="flex h-11 flex-none items-center text-[14px] font-semibold underline underline-offset-4">
                        수업 리포트
                      </Link>
                    ) : null}
                  </div>
                  <BoardCards studentId={studentId} group={g} />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

/** 수업 화면·수업 리포트 아래: 이 수업에서 공개된 판서. 없으면 아무것도 안 보여요. */
export function ClassBoardsSection({ studentId, lessonId, compact }: { studentId: number; lessonId: number; compact?: boolean }) {
  const [groups, setGroups] = useState<ClassBoardLesson[] | null>(null);

  useEffect(() => {
    classBoards
      .list(studentId, lessonId)
      .then(setGroups)
      .catch(() => setGroups([]));
  }, [studentId, lessonId]);

  if (!groups || !groups.length) return null;
  return (
    <section className={compact ? "px-5 pb-2 pt-9" : "mt-2 border-t border-[#E6E6E6] pt-5"} aria-labelledby="class-boards">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="class-boards" className={`m-0 font-bold tracking-[-0.02em] ${compact ? "text-[19px]" : "text-[16px]"}`}>
          이 수업 판서
        </h2>
        <Link href={BOARDS_TAB_HREF} className="flex h-9 flex-none items-center text-[14px] text-[#4A4A4A] underline underline-offset-4">
          판서 모아보기
        </Link>
      </div>
      <div className="flex flex-col gap-4">
        {groups.map((g) => (
          <BoardCards key={`${g.lesson_id ?? g.date}-${g.title}`} studentId={studentId} group={g} />
        ))}
      </div>
    </section>
  );
}
