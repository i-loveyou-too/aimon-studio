import { addDays, dayOfDate, weekdayName } from "@/lib/v2/format";
import type { ApiError, CalItem } from "@/lib/v2/api";

export type View = "month" | "week" | "day";

export const toMin = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
};
export const toHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Monday of the week that holds dateStr. */
export function weekStart(dateStr: string): string {
  const wd = dayOfDate(dateStr).wd; // 0 = 일
  return addDays(dateStr, -((wd + 6) % 7));
}

export function monthStart(dateStr: string): string {
  return `${dateStr.slice(0, 7)}-01`;
}

export function rangeOf(view: View, anchor: string): [string, string] {
  if (view === "day") return [anchor, anchor];
  if (view === "week") {
    const s = weekStart(anchor);
    return [s, addDays(s, 6)];
  }
  const first = monthStart(anchor);
  const s = weekStart(first);
  const [y, m] = first.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const e = addDays(weekStart(last), 6);
  return [s, e];
}

export function shift(view: View, anchor: string, dir: -1 | 1): string {
  if (view === "day") return addDays(anchor, dir);
  if (view === "week") return addDays(anchor, 7 * dir);
  const [y, m] = anchor.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + dir, 1));
  return t.toISOString().slice(0, 10);
}

export function title(view: View, anchor: string): string {
  const [y, m] = anchor.split("-").map(Number);
  if (view === "month") return `${y}년 ${m}월`;
  if (view === "day") {
    const d = dayOfDate(anchor);
    return `${d.m}월 ${d.d}일 (${weekdayName(d.wd)})`;
  }
  const s = weekStart(anchor);
  const e = addDays(s, 6);
  const a = dayOfDate(s);
  const b = dayOfDate(e);
  return a.m === b.m ? `${a.m}월 ${a.d}일–${b.d}일` : `${a.m}월 ${a.d}일–${b.m}월 ${b.d}일`;
}

export function dayLabel(dateStr: string): string {
  const d = dayOfDate(dateStr);
  return `${d.m}월 ${d.d}일 (${weekdayName(d.wd)})`;
}

/** Pastel per student, like colored pencils in a planner: fill + a darker line of the same hue. */
const TINTS = [
  { bg: "#FFF1B8", line: "#B08A00" }, // 레몬
  { bg: "#D5F0E3", line: "#2E8A5F" }, // 민트
  { bg: "#D9E9FB", line: "#3A6FB0" }, // 하늘
  { bg: "#E8DFF8", line: "#7457B8" }, // 라벤더
  { bg: "#FFE2D1", line: "#C2622A" }, // 피치
  { bg: "#FBDDE8", line: "#B84A77" }, // 장미
  { bg: "#E4EDD2", line: "#6C8530" }, // 세이지
];
export function tint(studentId: number) {
  return TINTS[studentId % TINTS.length];
}

export const live = (i: CalItem) => i.kind === "lesson" && i.status !== "cancelled" && i.status !== "rescheduled";

/** Lay overlapping lessons side by side: returns lane index and lane count per key. */
export function lanes(items: CalItem[]): Record<string, { lane: number; of: number }> {
  const out: Record<string, { lane: number; of: number }> = {};
  const sorted = [...items].sort((a, b) => toMin(a.start ?? "00:00") - toMin(b.start ?? "00:00"));
  let group: CalItem[] = [];
  let groupEnd = -1;
  const flush = () => {
    const ends: number[] = [];
    const lane: Record<string, number> = {};
    for (const it of group) {
      const s = toMin(it.start ?? "00:00");
      let k = ends.findIndex((e) => e <= s);
      if (k === -1) {
        k = ends.length;
        ends.push(0);
      }
      ends[k] = toMin(it.end ?? it.start ?? "00:00");
      lane[it.key] = k;
    }
    for (const it of group) out[it.key] = { lane: lane[it.key], of: ends.length };
    group = [];
  };
  for (const it of sorted) {
    const s = toMin(it.start ?? "00:00");
    if (group.length && s >= groupEnd) flush();
    group.push(it);
    groupEnd = Math.max(groupEnd, toMin(it.end ?? it.start ?? "00:00"));
  }
  if (group.length) flush();
  return out;
}

/** Runs a calendar write; on a time clash asks once and retries with allow_overlap. */
export async function withOverlapCheck<T>(run: (allow: boolean) => Promise<T>): Promise<T | null> {
  try {
    return await run(false);
  } catch (e) {
    const err = e as ApiError;
    if (err.status === 409 && err.data?.code === "overlap") {
      if (!window.confirm(err.message)) return null;
      return await run(true);
    }
    throw e;
  }
}

export const STATUS_STYLE: Record<string, string> = {
  scheduled: "",
  completed: "opacity-70",
  cancelled: "line-through opacity-60",
  rescheduled: "line-through opacity-45",
};
