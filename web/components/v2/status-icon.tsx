import type { AssignmentStatus } from "@/lib/v2/api";
import { HandBox, type BoxState } from "@/components/v2/hand";

export const STATUS_LABEL: Record<AssignmentStatus, string> = {
  review: "확인 대기",
  late: "마감 지남",
  resubmit: "다시 내기 요청",
  pending: "아직 안 냄",
  done: "확인 완료",
};

export const STATUS_COLOR: Record<AssignmentStatus, string> = {
  review: "#000",
  late: "#B33F00",
  resubmit: "#B33F00",
  pending: "#4A4A4A",
  done: "#4A4A4A",
};

export function statusLabel(status: AssignmentStatus, lateDays?: number | null): string {
  if (status === "late" && lateDays) return `마감 ${lateDays}일 지남`;
  return STATUS_LABEL[status];
}

/** 손그림 체크박스로 상태를 보여 줘요 (학생 메인 체크리스트와 같은 표시). */
export const STATUS_BOX: Record<AssignmentStatus, BoxState> = {
  pending: "empty",
  late: "empty",
  review: "submitted",
  resubmit: "attention",
  done: "checked",
};

export function StatusIcon({ status, size = 15 }: { status: AssignmentStatus; size?: number }) {
  // 손그림은 테두리가 들쭉날쭉해서 같은 줄 글자와 맞추려면 조금 더 크게 그려요.
  return <HandBox state={STATUS_BOX[status]} size={Math.round(size * 1.35)} className="flex-none" />;
}

export function StatusTag({ status, lateDays, size = "sm" }: { status: AssignmentStatus; lateDays?: number | null; size?: "sm" | "md" }) {
  return (
    <span
      className={`inline-flex items-center gap-[6px] font-medium ${size === "md" ? "text-[15px]" : "text-[14px]"}`}
      style={{ color: STATUS_COLOR[status] }}
    >
      <StatusIcon status={status} size={size === "md" ? 16 : 15} />
      {statusLabel(status, lateDays)}
    </span>
  );
}
