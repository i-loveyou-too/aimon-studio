import { STUDENT_STATUS_LABEL, type StudentStatus } from "@/lib/v2/api";

const LOOK: Record<StudentStatus, string> = {
  active: "bg-[#E9F6EE] text-[#1E6E40]",
  paused: "bg-[#FFF4D1] text-[#7A5B00]",
  left: "bg-[#EFEFEF] text-[#5C5C5C]",
};

export function StudentStatusTag({ status }: { status: StudentStatus }) {
  return (
    <span className={`inline-flex h-7 items-center rounded-md px-2 text-[13px] font-semibold ${LOOK[status]}`}>{STUDENT_STATUS_LABEL[status]}</span>
  );
}
