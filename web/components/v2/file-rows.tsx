import type { ReactNode } from "react";
import { fileSize } from "@/lib/v2/format";
import { HandArrow } from "@/components/v2/hand";

export type FileRowItem = {
  key: string;
  name: string;
  /** 시험지 · 해설지 · 받은 자료 · 내가 낸 파일 */
  label?: string;
  size?: number;
  contentType?: string;
  openUrl: string;
  /** 서버가 첨부(attachment)로 보내는 주소. 휴대폰·iPad Safari에서도 '받기'로 저장돼요. */
  downloadUrl?: string;
  /** 브라우저에서 PDF를 만들어 받는 경우 (판서 필기본) */
  onDownload?: () => void;
  downloadBusy?: boolean;
  /** 같은 탭에서 여는 화면 (판서 열람) */
  sameTab?: boolean;
  /** 이름 아래 동작 문구. 기본 "열기" (사이트 안 뷰어는 "보기") */
  openText?: string;
  /** 줄 끝에 붙는 버튼 (예: 취소, 지우기) */
  extra?: ReactNode;
};

/**
 * 파일 한 줄: 이름은 누르면 새 탭에서 열리고, 오른쪽 '받기'는 바로 저장돼요.
 * 일반 과제·모의고사·수업 화면·성장기록에서 같은 모양으로 써요. 테두리 상자 대신 얇은 줄로만 나눠요.
 */
export function FileRows({ items, ariaLabel }: { items: FileRowItem[]; ariaLabel?: string }) {
  if (!items.length) return null;
  return (
    <ul className="m-0 flex list-none flex-col p-0" aria-label={ariaLabel}>
      {items.map((f) => (
        <li key={f.key} className="flex min-h-[52px] items-center gap-3 border-b border-[#EFEFEF] last:border-b-0">
          <span className="w-9 flex-none text-[12px] font-semibold text-[#8F3200]">
            {f.contentType?.startsWith("image/") ? "사진" : "PDF"}
          </span>
          <a href={f.openUrl} target={f.sameTab ? undefined : "_blank"} rel="noreferrer" className="flex min-w-0 flex-1 flex-col gap-[2px] py-2">
            <span className="truncate text-[15px] font-semibold">{f.name}</span>
            <span className="text-[13px] text-[#5C5C5C]">
              {[f.label, f.size ? fileSize(f.size) : null, f.openText ?? "열기"].filter(Boolean).join(" · ")}
            </span>
          </a>
          {f.onDownload ? (
            <button
              type="button"
              onClick={f.onDownload}
              disabled={f.downloadBusy}
              aria-label={`${f.name} 받기`}
              className="flex h-11 flex-none items-center gap-1 px-2 text-[14px] font-semibold disabled:opacity-50"
            >
              <HandArrow size={18} rotate={90} />
              {f.downloadBusy ? "만드는 중…" : "받기"}
            </button>
          ) : f.downloadUrl ? (
            <a href={f.downloadUrl} download={f.name} aria-label={`${f.name} 받기`} className="flex h-11 flex-none items-center gap-1 px-2 text-[14px] font-semibold">
              <HandArrow size={18} rotate={90} />
              받기
            </a>
          ) : null}
          {f.extra}
        </li>
      ))}
    </ul>
  );
}
