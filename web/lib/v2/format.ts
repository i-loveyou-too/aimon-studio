// All dates are shown in Korean time, whatever the device's timezone.
const TZ = "Asia/Seoul";
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

type Parts = { y: number; m: number; d: number; hh: number; mm: number; wd: number };

export function kst(iso: string | Date): Parts {
  const date = typeof iso === "string" ? new Date(iso) : iso;
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
    weekday: "short",
  });
  const p: Record<string, string> = {};
  f.formatToParts(date).forEach((x) => {
    p[x.type] = x.value;
  });
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, wd: wdMap[p.weekday] };
}

/** "2026-11-17" for a KST calendar day */
export function ymd(iso: string | Date): string {
  const p = kst(iso);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

export function dayOfDate(dateStr: string): { m: number; d: number; wd: number } {
  const [y, m, d] = dateStr.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { m, d, wd };
}

export function weekdayName(wd: number): string {
  return WEEKDAYS[wd];
}

export function addDays(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function hourPhrase(hh: number, mm: number): string {
  const half = hh < 12 ? "오전" : hh < 18 ? "오후" : "저녁";
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${half} ${h12}시${mm ? ` ${mm}분` : ""}`;
}

/** "오늘 저녁 6시", "내일 오후 2시", "수요일 저녁 6시", "11월 24일 저녁 6시" */
export function dueText(iso: string, now = new Date()): string {
  const p = kst(iso);
  const today = ymd(now);
  const day = ymd(iso);
  const time = hourPhrase(p.hh, p.mm);
  if (day === today) return `오늘 ${time}`;
  if (day === addDays(today, 1)) return `내일 ${time}`;
  const diff = Math.round((Date.parse(day) - Date.parse(today)) / 86400000);
  if (diff > 1 && diff < 7) return `${WEEKDAYS[p.wd]}요일 ${time}`;
  return `${p.m}월 ${p.d}일 ${time}`;
}

/** "11.17 (화) 18:00" — dense, for the teacher table */
export function shortDateTime(iso: string): string {
  const p = kst(iso);
  return `${p.m}.${p.d} (${WEEKDAYS[p.wd]}) ${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
}

/** "11월 14일 토요일 오후 2시" */
export function longDateTime(iso: string): string {
  const p = kst(iso);
  return `${p.m}월 ${p.d}일 ${WEEKDAYS[p.wd]}요일 ${hourPhrase(p.hh, p.mm)}`;
}

/** Build an ISO string for a KST wall-clock time. */
export function kstIso(dateStr: string, hh: number, mm = 0): string {
  return `${dateStr}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`;
}

/** 을/를 — handles Hangul, digits and Latin initials well enough for titles like "FIX 07". */
export function objectParticle(word: string): string {
  const last = word.trim().slice(-1);
  if (!last) return "를";
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? "을" : "를";
  if (/[0-9]/.test(last)) return "136780".includes(last) ? "을" : "를";
  if (/[A-Za-z]/.test(last)) return "lmnrLMNR".includes(last) ? "을" : "를";
  return "를";
}

/** "FIX 07 삼각함수 그래프 오답 교정" → "FIX 07" */
export function shortTitle(title: string): string {
  const m = title.match(/^([A-Za-z]+\s?\d+)/);
  return m ? m[1] : title;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/** "11월 9일–15일", "11월 24일–12월 7일" */
export function periodText(start: string, end: string): string {
  const a = dayOfDate(start);
  const b = dayOfDate(end);
  return a.m === b.m ? `${a.m}월 ${a.d}일–${b.d}일` : `${a.m}월 ${a.d}일–${b.m}월 ${b.d}일`;
}

/** Monday..Sunday (YYYY-MM-DD) of the week containing dateStr, shifted by `weeks`. */
export function weekRange(dateStr: string, weeks = 0): [string, string] {
  const { wd } = dayOfDate(dateStr);
  const monday = addDays(dateStr, -((wd + 6) % 7) + weeks * 7);
  return [monday, addDays(monday, 6)];
}

/** First..last day of the month containing dateStr, shifted by `months`. */
export function monthRange(dateStr: string, months = 0): [string, string] {
  const [y, m] = dateStr.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(y, m + months, 0));
  return [first.toISOString().slice(0, 10), last.toISOString().slice(0, 10)];
}
