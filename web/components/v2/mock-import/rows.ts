import type { ImportIssue, ImportRow } from "@/lib/v2/api";

export const blankRow = (no: number): ImportRow => ({
  no,
  form: "choice",
  answer: "",
  answer_status: "unverified",
  answer_from: null,
  points: null,
  area: null,
  big_unit: null,
  unit: null,
  concept: null,
  qtype: null,
  difficulty: null,
  source_note: null,
  public_rate: null,
});

const CIRCLED: Record<string, string> = { "①": "1", "②": "2", "③": "3", "④": "4", "⑤": "5" };
export const normAnswer = (v: string) =>
  v
    .replace(/[①②③④⑤]/g, (c) => CIRCLED[c])
    .replace(/\s+/g, "")
    .replace(/(번|점)$/, "")
    .slice(0, 20);

/** Same checks as the server (mock_parse.check_rows), live while editing. */
export function checkRows(rows: ImportRow[], count?: number | null, total?: number | null): ImportIssue[] {
  const issues: ImportIssue[] = [];
  const nos = rows.map((r) => r.no);
  const dup = Array.from(new Set(nos.filter((n, i) => nos.indexOf(n) !== i))).sort((a, b) => a - b);
  if (dup.length) issues.push({ code: "duplicate", message: "번호가 겹치는 문항이 있어요.", nos: dup });
  if (nos.length) {
    const top = Math.max(...nos, count ?? 0);
    const have = new Set(nos);
    const missing = Array.from({ length: top }, (_, i) => i + 1).filter((n) => !have.has(n));
    if (missing.length) issues.push({ code: "missing", message: "빠진 번호가 있어요.", nos: missing });
  }
  const need = rows.filter((r) => r.form !== "essay" && (!r.answer || r.answer_status !== "verified")).map((r) => r.no);
  if (need.length) issues.push({ code: "answer", message: "정답 확인이 필요해요. 확인 전에는 자동 채점하지 않아요.", nos: need });
  const bad = rows.filter((r) => r.form === "choice" && r.answer && !["1", "2", "3", "4", "5"].includes(r.answer)).map((r) => r.no);
  if (bad.length) issues.push({ code: "choice", message: "객관식인데 정답이 1–5가 아니에요.", nos: bad });
  const known = rows.filter((r) => r.points !== null);
  if (known.length && known.length < rows.length)
    issues.push({ code: "points_partial", message: "배점이 빠진 문항이 있어요.", nos: rows.filter((r) => r.points === null).map((r) => r.no) });
  const sum = known.reduce((s, r) => s + (r.points ?? 0), 0);
  if (total && known.length === rows.length && rows.length && sum !== total)
    issues.push({ code: "points_total", message: `배점 합이 ${sum}점이라 ${total}점과 달라요.`, nos: [] });
  return issues;
}

/**
 * "1.③ 2.⑤ 21번 17" → {1:"3", 2:"5", 21:"17"}; a bare run like "35241 15 22" fills from ``from``.
 * Returns null when nothing could be read.
 */
export function parseAnswers(text: string, from = 1): Record<number, string> | null {
  const t = text.replace(/[①②③④⑤]/g, (c) => CIRCLED[c]);
  const pairs = Array.from(t.matchAll(/(\d{1,3})\s*(?:번|\.|\)|:|-|=)\s*(\d{1,3})/g));
  if (pairs.length) {
    const out: Record<number, string> = {};
    pairs.forEach((m) => (out[Number(m[1])] = m[2]));
    return out;
  }
  const tokens = t.split(/[\s,/]+/).filter(Boolean);
  if (!tokens.length) return null;
  // "35241" with no spaces: one digit per question
  const list = tokens.length === 1 && /^[1-5]{2,}$/.test(tokens[0]) ? tokens[0].split("") : tokens;
  const out: Record<number, string> = {};
  list.forEach((v, i) => (out[from + i] = v));
  return out;
}

/** "3" for all, "2,2,3,3,4" in order, or "1-10:3, 11-20:4". */
export function parsePoints(text: string, nos: number[]): Record<number, number> | null {
  const t = text.trim();
  if (!t) return null;
  const out: Record<number, number> = {};
  const ranges = Array.from(t.matchAll(/(\d+)\s*[-~]\s*(\d+)\s*[:=]\s*(\d+)/g));
  if (ranges.length) {
    ranges.forEach((m) => {
      for (let n = Number(m[1]); n <= Number(m[2]); n++) out[n] = Number(m[3]);
    });
    return out;
  }
  const tokens = t.split(/[\s,]+/).filter(Boolean).map(Number);
  if (tokens.some((x) => !Number.isFinite(x))) return null;
  if (tokens.length === 1) nos.forEach((n) => (out[n] = tokens[0]));
  else nos.forEach((n, i) => tokens[i] !== undefined && (out[n] = tokens[i]));
  return out;
}
