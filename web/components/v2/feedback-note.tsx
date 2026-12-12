import { Fragment, ReactNode } from "react";
import type { Feedback } from "@/lib/v2/api";
import { HandArrow, HandCircle, HandSlash, HandX, StarRating } from "@/components/v2/hand";

/** Teacher notes support two pen marks: ==highlight== and ~~crossed out~~. */
export function PenText({ text }: { text: string }) {
  const parts = text.split(/(==[^=]+==|~~[^~]+~~)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (p.startsWith("==") && p.endsWith("==") && p.length > 4) return <span key={i} className="v2-hl">{p.slice(2, -2)}</span>;
        if (p.startsWith("~~") && p.endsWith("~~") && p.length > 4)
          return (
            <span key={i} className="line-through decoration-[#E0560F] decoration-2">
              {p.slice(2, -2)}
            </span>
          );
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

function NoteBlock({ icon, title, children }: { icon?: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-[6px]">
      <h3 className="m-0 flex items-center gap-2 text-[15px] font-bold">
        {icon}
        {title}
      </h3>
      {children}
    </div>
  );
}

function Para({ text }: { text: string }) {
  return (
    <p className="m-0 whitespace-pre-wrap break-words text-[16px] leading-[1.7]">
      <PenText text={text} />
    </p>
  );
}

/** The graph-paper feedback note exactly as the student sees it. */
export function FeedbackNote({ fb }: { fb: Feedback }) {
  return (
    <div className="v2-graph flex flex-col gap-[22px] rounded-md border border-[#E3DED0] px-[18px] pb-[22px] pt-5">
      {fb.understanding ? (
        <div className="flex items-center justify-between">
          <span className="text-[15px] font-semibold">이해도</span>
          <StarRating value={fb.understanding} />
        </div>
      ) : null}
      {fb.good ? (
        <NoteBlock icon={<HandCircle />} title="잘한 점">
          <Para text={fb.good} />
        </NoteBlock>
      ) : null}
      {fb.fix ? (
        <NoteBlock icon={<HandX />} title="고칠 점">
          <Para text={fb.fix} />
        </NoteBlock>
      ) : null}
      {fb.wrong_items.length ? (
        <div className="flex flex-col gap-[10px]">
          <h3 className="m-0 text-[15px] font-bold">틀린 문항</h3>
          <div className="flex flex-wrap items-center gap-[6px]">
            {fb.wrong_items.map((n, i) => (
              <span key={`${n}-${i}`} className="relative flex h-9 min-w-10 items-center justify-center px-1 text-[16px] font-semibold">
                {n}
                <HandSlash variant={i} className="absolute inset-0 h-full w-full" />
              </span>
            ))}
            {fb.wrong_note ? (
              <span className="ml-2 flex items-center gap-[6px] text-[14px] text-[#4A4A4A]">
                <HandArrow size={22} color="#4A4A4A" />
                {fb.wrong_note}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {fb.next_prep ? (
        <div className="border-t border-[#DCD6C6] pt-[18px]">
          <NoteBlock icon={<HandArrow />} title="다음 수업 준비">
            <Para text={fb.next_prep} />
          </NoteBlock>
        </div>
      ) : null}
    </div>
  );
}
