import Link from "next/link";
import type { Assignment } from "@/lib/v2/api";
import { dueText } from "@/lib/v2/format";
import { HandBox, HandStar, type BoxState } from "@/components/v2/hand";

function lineFor(a: Assignment): { top: string; topStrong: boolean; bottom: string; box: BoxState } {
  switch (a.status) {
    case "late":
      return { top: `마감 ${a.late_days ?? 1}일 지남`, topStrong: true, bottom: "지금이라도 내면 림쌤이 확인해요", box: "empty" };
    case "resubmit":
      return { top: "다시 내 주세요", topStrong: true, bottom: a.teacher_memo ? `림쌤: ${a.teacher_memo}` : "림쌤이 다시 내 달라고 했어요", box: "attention" };
    case "review":
      return { top: `${dueText(a.due_at)} 마감`, topStrong: false, bottom: "냈어요. 림쌤 확인을 기다리는 중", box: "submitted" };
    case "done":
      return { top: "확인 완료", topStrong: false, bottom: a.teacher_memo ? `림쌤: ${a.teacher_memo}` : "림쌤이 확인했어요", box: "checked" };
    default: {
      const due = dueText(a.due_at);
      return { top: `${due} 마감`, topStrong: due.startsWith("오늘"), bottom: a.textbook_label || a.description || "아직 안 냈어요", box: "empty" };
    }
  }
}

export function TaskRow({ a, last }: { a: Assignment; last?: boolean }) {
  const l = lineFor(a);
  const waitingForPaper = a.kind === "mock" && a.mock_ready === false;
  const href = waitingForPaper ? null : a.kind === "mock" ? `/v2/mock/${a.id}` : a.lesson_id ? `/v2/lesson/${a.lesson_id}#a-${a.id}` : `/v2/assignments#a-${a.id}`;
  const content = (
    <>
      <span className={`text-[14px] ${l.topStrong ? "font-semibold text-[#B33F00]" : "text-[#4A4A4A]"}`}>{l.top}</span>
      <span className="flex items-start gap-1 text-[16px] font-semibold leading-[1.4]">
        {a.title}
        {a.priority === "high" ? (
          <span className="flex-none" role="img" aria-label="중요">
            <HandStar size={18} rotate={-8} />
          </span>
        ) : null}
      </span>
      <span className="text-[14px] leading-[1.45] text-[#4A4A4A]">{waitingForPaper ? "선생님이 시험지를 연결하면 응시할 수 있어요." : l.bottom}</span>
    </>
  );
  return (
    <li className={`flex items-start gap-3 ${last ? "" : "border-b border-[#EFEFEF]"}`}>
      <HandBox state={l.box} className="mt-[17px] flex-none" />
      {href ? <Link href={href} className="flex min-w-0 flex-1 flex-col gap-[5px] py-4">{content}</Link> : <div className="flex min-w-0 flex-1 flex-col gap-[5px] py-4">{content}</div>}
    </li>
  );
}
