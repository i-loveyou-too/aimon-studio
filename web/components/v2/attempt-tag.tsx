import type { MockAttemptRow } from "@/lib/v2/api";
import { StatusIcon } from "@/components/v2/status-icon";

export type GroupKey = "review" | "notes" | "resubmit" | "unshared" | "waiting" | "shared";

export const GROUPS: { key: GroupKey; label: string }[] = [
  { key: "review", label: "확정할 성적" },
  { key: "notes", label: "오답노트 기다리는 중" },
  { key: "resubmit", label: "다시 내기 요청" },
  { key: "unshared", label: "확정했지만 공개 전" },
  { key: "waiting", label: "아직 안 냄" },
  { key: "shared", label: "학생·학부모에게 공개함" },
];

export function groupOf(r: MockAttemptRow): GroupKey {
  if (r.status === "submitted") return "review";
  if (r.status === "resubmit") return "resubmit";
  if (r.status === "confirmed") return r.is_shared ? "shared" : "unshared";
  return r.taken_at ? "notes" : "waiting";
}

/** Status in the same icon language as homework. */
export function AttemptTag({ r }: { r: Pick<MockAttemptRow, "status" | "is_shared" | "taken_at"> }) {
  const g = groupOf(r as MockAttemptRow);
  const map: Record<GroupKey, { icon: "review" | "late" | "resubmit" | "pending" | "done"; text: string; color: string }> = {
    review: { icon: "review", text: "확정 대기", color: "#000" },
    notes: { icon: "pending", text: "오답노트 전", color: "#4A4A4A" },
    resubmit: { icon: "resubmit", text: "다시 내기 요청", color: "#B33F00" },
    unshared: { icon: "done", text: "확정, 공개 전", color: "#000" },
    waiting: { icon: "pending", text: "아직 안 냄", color: "#4A4A4A" },
    shared: { icon: "done", text: "공개함", color: "#000" },
  };
  const m = map[g];
  return (
    <span className="inline-flex items-center gap-[7px] text-[14px] font-medium" style={{ color: m.color }}>
      <StatusIcon status={m.icon} />
      {m.text}
    </span>
  );
}
