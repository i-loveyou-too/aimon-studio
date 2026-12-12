"use client";

import type { ReactNode } from "react";
import type { Submission } from "@/lib/v2/api";
import { FileRows } from "@/components/v2/file-rows";

/** 한 번에 낸 파일 묶음 (제출 날짜·시각별). 최근 묶음이 위로 와요. */
export type SubmissionBatch = { key: string; at: Date | null; byTeacher: boolean; isNew: boolean; files: Submission[] };

export function batchesOf(subs: Submission[]): SubmissionBatch[] {
  const map = new Map<string, SubmissionBatch>();
  for (const s of subs) {
    const raw = s.batch_at ?? s.submitted_at ?? s.created_at;
    const byTeacher = s.submitted_by === "teacher";
    const key = `${raw ?? "?"}|${byTeacher ? "t" : "s"}`;
    let b = map.get(key);
    if (!b) {
      b = { key, at: raw ? new Date(raw) : null, byTeacher, isNew: false, files: [] };
      map.set(key, b);
    }
    b.files.push(s);
    if (s.is_new) b.isNew = true;
  }
  return Array.from(map.values()).sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));
}

export function batchLabel(b: SubmissionBatch): string {
  if (!b.at) return "제출";
  const d = b.at;
  const kst = new Date(d.getTime() + (9 * 60 + d.getTimezoneOffset()) * 60000);
  const h = kst.getHours();
  const date = `${kst.getMonth() + 1}월 ${kst.getDate()}일`;
  // 선생님 대리 등록은 '실제 제출일'만 받아요(시각은 의미 없음).
  if (b.byTeacher) return `${date} 제출`;
  const time = `${h < 12 ? "오전" : "오후"} ${h % 12 === 0 ? 12 : h % 12}:${String(kst.getMinutes()).padStart(2, "0")}`;
  return `${date} ${time} 제출`;
}

/**
 * 제출 이력: 처음 낸 것과 추가로 낸 것이 모두 남고, 제출 날짜별로 묶여 보여요.
 * 학생 화면·선생님 화면이 같은 모양을 써요. 선생님이 아직 확인하지 않은 묶음에는 '새로 냄'이 붙어요.
 */
export function SubmissionHistory({
  submissions,
  openUrl,
  downloadUrl,
  fileExtra,
  label = "제출 이력",
  thumbnails,
}: {
  submissions: Submission[];
  openUrl: (s: Submission) => string;
  downloadUrl?: (s: Submission) => string;
  fileExtra?: (s: Submission) => ReactNode;
  label?: string;
  /** 선생님 화면: 사진은 미리보기로 */
  thumbnails?: boolean;
}) {
  const batches = batchesOf(submissions);
  if (!batches.length) return null;
  const multi = batches.length > 1;
  return (
    <section aria-label={label} className="flex flex-col gap-3">
      {multi ? <p className="m-0 text-[13px] text-[#5C5C5C]">{label} · {batches.length}번 냄</p> : null}
      {batches.map((b, i) => {
        const imgs = thumbnails ? b.files.filter((s) => s.content_type.startsWith("image/")) : [];
        const rest = thumbnails ? b.files.filter((s) => !s.content_type.startsWith("image/")) : b.files;
        return (
          <div key={b.key} role="group" aria-label={batchLabel(b)} data-new={b.isNew ? "1" : undefined} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="font-semibold">{batchLabel(b)}</span>
              {multi ? <span className="text-[#5C5C5C]">{i === batches.length - 1 ? "처음 제출" : "추가 제출"}</span> : null}
              {b.byTeacher ? <span className="text-[#5C5C5C]">선생님 대리 등록</span> : null}
              {b.isNew ? <span className="rounded-full bg-[#D63A1E] px-2 py-[1px] text-[12px] font-semibold text-white">새로 냄</span> : null}
              <span className="text-[#8A877D]">{b.files.length}개</span>
            </div>
            {imgs.length ? (
              <div className="grid grid-cols-3 gap-2">
                {imgs.map((s, k) => (
                  <a key={s.id} href={openUrl(s)} target="_blank" rel="noreferrer" className="relative block aspect-[3/4] overflow-hidden rounded border border-[#DDD8CA] bg-[#FBFAF6]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={openUrl(s)} alt={`${batchLabel(b)} ${k + 1}번째 사진`} className="h-full w-full object-cover" loading="lazy" />
                  </a>
                ))}
              </div>
            ) : null}
            <FileRows
              ariaLabel={`${batchLabel(b)} 파일`}
              items={rest.map((s) => ({
                key: `s${s.id}`,
                name: s.file_name,
                label: s.submitted_by === "teacher" ? "대리 등록" : "낸 파일",
                size: s.size,
                contentType: s.content_type,
                openUrl: openUrl(s),
                downloadUrl: downloadUrl?.(s),
                extra: fileExtra?.(s),
              }))}
            />
          </div>
        );
      })}
    </section>
  );
}
