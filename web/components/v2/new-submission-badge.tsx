import type { Assignment } from "@/lib/v2/api";

/** 이미 낸 과제에 학생이 추가로 냈는데 선생님이 아직 확인하지 않았을 때만 보여요. */
export function NewSubmissionBadge({ a }: { a: Pick<Assignment, "new_submission_count" | "submissions"> }) {
  const n = a.new_submission_count ?? 0;
  if (!n || a.submissions.length <= n) return null;
  return (
    <span className="inline-flex items-center rounded-full bg-[#D63A1E] px-2 py-[1px] text-[12px] font-semibold text-white" aria-label={`새 추가 제출 ${n}개, 아직 확인 전`}>
      추가 제출 {n}
    </span>
  );
}
