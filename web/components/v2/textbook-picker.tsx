"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { textbooks, type StudentTextbook, type TextbookRange } from "@/lib/v2/api";
import { shortDateTime } from "@/lib/v2/format";

export function pagesText(from?: number | null, to?: number | null): string {
  if (from && to && to !== from) return `${from}–${to}쪽`;
  if (from || to) return `${from || to}쪽`;
  return "";
}

/** What the homework title becomes when the teacher leaves it empty (same rule as the server). */
export function autoTitle(book: StudentTextbook | undefined, r: TextbookRange | null): string {
  if (!book || !r) return "";
  const name = book.textbook.short_title || book.textbook.title;
  const pages = pagesText(r.page_from, r.page_to);
  return [name, pages ? null : r.unit, pages, r.problems].filter(Boolean).join(" ");
}

const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(/[^0-9]/g, "")) || null);

/**
 * The student's textbooks, 주교재 first. Picking one opens the range fields, with the first page
 * set to where the last homework from that book stopped.
 */
export function TextbookPicker({
  studentId,
  value,
  onChange,
}: {
  studentId: number;
  value: TextbookRange | null;
  onChange: (range: TextbookRange | null, book: StudentTextbook | undefined) => void;
}) {
  const [list, setList] = useState<StudentTextbook[] | null>(null);

  useEffect(() => {
    setList(null);
    onChange(null, undefined);
    textbooks
      .ofStudent(studentId)
      .then((rows) => setList(rows.filter((r) => r.is_active)))
      .catch(() => setList([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId]);

  if (list === null) return null;
  const sel = list.find((b) => b.textbook.id === value?.textbook_id);
  const set = (patch: Partial<TextbookRange>) => value && onChange({ ...value, ...patch }, sel);

  const field = "h-11 w-full min-w-0 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";

  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-2 flex w-full items-baseline justify-between p-0">
        <span className="text-[15px] font-semibold">교재에서 내기</span>
        <Link href={`/v2/teacher/textbooks?student=${studentId}`} target="_blank" className="text-[13px] underline underline-offset-4">
          교재 정하기
        </Link>
      </legend>
      {!list.length ? (
        <p className="m-0 text-[14px] text-[#5C5C5C]">이 학생 교재가 아직 없어요. 교재를 정하면 여기에 쭉 떠요.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-[6px] p-0" role="radiogroup" aria-label="교재">
          {list.map((b) => {
            const on = b.textbook.id === value?.textbook_id;
            return (
              <li key={b.link_id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() =>
                    on
                      ? onChange(null, undefined)
                      : onChange({ textbook_id: b.textbook.id, page_from: b.next_page, page_to: null, unit: null, problems: null }, b)
                  }
                  className={`flex w-full min-w-0 items-start gap-3 rounded-xl px-3 py-[10px] text-left ${on ? "border-2 border-black" : "border border-[#DADADA]"}`}
                >
                  <span className={`mt-[2px] flex-none text-[12px] font-semibold ${b.role === "main" ? "text-black" : "text-[#6E6E6E]"}`}>
                    {b.role === "main" ? "주교재" : "부교재"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
                    <span className="truncate text-[15px] font-semibold">{b.textbook.title}</span>
                    <span className="truncate text-[13px] text-[#5C5C5C]">
                      {b.last
                        ? `지난 과제 ${[b.last.unit, pagesText(b.last.page_from, b.last.page_to), b.last.problems].filter(Boolean).join(", ")} (${shortDateTime(b.last.due_at)} 마감)`
                        : "아직 이 교재로 낸 과제가 없어요"}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {sel && value ? (
        <div className="mt-1 flex flex-col gap-2 rounded-xl bg-[#F6F6F6] p-3">
          {sel.textbook.units.length ? (
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[13px] font-semibold">단원</span>
              <select
                className={field}
                value={value.unit ?? ""}
                onChange={(e) => {
                  const u = sel.textbook.units.find((x) => x.name === e.target.value);
                  set({ unit: e.target.value || null, ...(u ? { page_from: u.page_from, page_to: u.page_to } : {}) });
                }}
              >
                <option value="">단원 안 고름</option>
                {sel.textbook.units.map((u) => (
                  <option key={u.name} value={u.name}>
                    {u.name}
                    {u.page_from ? ` (${pagesText(u.page_from, u.page_to)})` : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[13px] font-semibold">시작 쪽</span>
              <input className={field} inputMode="numeric" value={value.page_from ?? ""} onChange={(e) => set({ page_from: num(e.target.value) })} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[13px] font-semibold">끝 쪽</span>
              <input className={field} inputMode="numeric" value={value.page_to ?? ""} onChange={(e) => set({ page_to: num(e.target.value) })} />
            </label>
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[13px] font-semibold">문항</span>
              <input className={field} value={value.problems ?? ""} onChange={(e) => set({ problems: e.target.value || null })} placeholder="12–30번" />
            </label>
          </div>
          {sel.next_page && value.page_from === sel.next_page ? <p className="m-0 text-[12px] text-[#5C5C5C]">시작 쪽은 지난 과제 다음 쪽({sel.next_page}쪽)으로 채워 뒀어요.</p> : null}
        </div>
      ) : null}
    </fieldset>
  );
}
