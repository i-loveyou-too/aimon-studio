// Hand-drawn marks, like a teacher's pen on a worksheet.
// Paths are deliberately a little uneven; keep them that way.

type MarkProps = { size?: number; className?: string; rotate?: number };

export const HAND_STAR_PATH =
  "M15.8 3.8c1.2 2.9 2.2 5.6 3.5 8.4 3 .1 6.1.2 9.2.6-2.4 2-4.7 3.8-7.2 5.8.8 2.9 1.7 5.9 2.5 8.9-2.6-1.6-5-3.3-7.6-5-2.5 1.8-5 3.4-7.6 5.2.8-3 1.6-5.9 2.5-8.9-2.4-1.8-4.8-3.7-7.2-5.7 3.1-.3 6.1-.4 9.2-.6 1-2.8 1.9-5.8 2.9-8.7z";
export const HAND_BOX_PATH = "M5.4 6.6c7.2-.7 14.4-.8 21.4-.2.6 6.6.6 13.2.1 19.9-7.1.6-14.2.5-21.3-.1-.6-6.5-.7-13.1-.2-19.6z";
const STAR = HAND_STAR_PATH;
const BOX = HAND_BOX_PATH;

export const PEN_RED = "#D63A1E";
export const PEN_GREEN = "#1E8E4E";

export function HandStar({ size = 24, className, rotate = 0, filled = true }: MarkProps & { filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className={className} style={{ transform: `rotate(${rotate}deg)` }}>
      <path
        d={STAR}
        fill={filled ? "#FFD60A" : "none"}
        stroke={filled ? "#000" : "#A8A08C"}
        strokeWidth={filled ? 1.9 : 1.6}
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function HandCircle({ size = 24, className, color = PEN_GREEN }: MarkProps & { color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke={color} strokeWidth={2.6} strokeLinecap="round" aria-hidden="true" className={className}>
      <path d="M17.5 4.2C10.8 3.4 4.6 8.1 4.3 15.2c-.3 7 5.1 12.6 12 12.5 6.6-.1 11.6-5.3 11.4-11.7C27.5 9.6 22.9 4.9 16.3 5.3c-2.4.2-4.6 1-6.1 2.3" />
    </svg>
  );
}

export function HandX({ size = 24, className }: MarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke={PEN_RED} strokeWidth={2.8} strokeLinecap="round" aria-hidden="true" className={className}>
      <path d="M7.2 6.8c4.6 5.2 11.8 13.1 17.6 19.4" />
      <path d="M24.6 6.1c-5.1 5.6-12.4 13.6-17.9 20.3" />
    </svg>
  );
}

export function HandArrow({ size = 24, className, color = "#000", rotate = 0 }: MarkProps & { color?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={rotate ? { transform: `rotate(${rotate}deg)` } : undefined}
    >
      <path d="M4.5 19.5c5.3-1.6 11.8-2.4 21.6-3.4" />
      <path d="M19.8 9.6c2.3 2.2 4.6 4.3 6.6 6.3-2.4 1.9-4.8 3.9-7.1 6.2" />
    </svg>
  );
}

/** A wrong answer: red slash drawn over the item number. */
export function HandSlash({ className, variant = 0 }: { className?: string; variant?: number }) {
  const paths = [
    "M11 29c5.4-7.6 11.6-15.4 18.6-22.6",
    "M12 28.5c5-7.2 11.2-15 17.8-22.4",
    "M10.4 29.4c5.8-7.4 12-15.6 19-23.2",
  ];
  return (
    <svg viewBox="0 0 40 36" fill="none" stroke={PEN_RED} strokeWidth={2.4} strokeLinecap="round" aria-hidden="true" className={className}>
      <path d={paths[variant % paths.length]} />
    </svg>
  );
}

/**
 * empty: 아직 안 함 · submitted: 학생이 냄 (검은 체크, 확인 대기) · checked: 림쌤이 확인 (빨간 체크)
 * attention: 다시 해야 함 (빨간 느낌표)
 */
export type BoxState = "empty" | "submitted" | "checked" | "attention";

/** Hand-drawn checkbox in front of a task. */
export function HandBox({ state, size = 28, className }: { state: BoxState; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className} style={{ overflow: "visible" }}>
      <path d={BOX} stroke="#000" strokeWidth={2} />
      {state === "checked" ? <path d="M9.2 15.6c2.1 1.5 3.8 3.6 5.3 6.4 3.6-7.6 8.8-14 15.6-19.4" stroke={PEN_RED} strokeWidth={3} /> : null}
      {state === "submitted" ? <path d="M10 16.4c1.8 1.3 3.2 3 4.5 5.2 2.9-5.6 6.4-10.2 11-14" stroke="#000" strokeWidth={2.4} /> : null}
      {state === "attention" ? (
        <>
          <path d="M16.2 10.4c-.2 3.2-.3 5.8-.1 8.6" stroke={PEN_RED} strokeWidth={3} />
          <path d="M16 22.6v.4" stroke={PEN_RED} strokeWidth={3.4} />
        </>
      ) : null}
    </svg>
  );
}

/** 이해도: 5 hand stars, slightly tilted. */
export function StarRating({ value, max = 5 }: { value: number; max?: number }) {
  const tilts = [0, -6, 4, -3, 7];
  return (
    <span className="flex gap-px" role="img" aria-label={`${max}점 중 ${value}점`}>
      {Array.from({ length: max }, (_, i) => (
        <HandStar key={i} filled={i < value} rotate={tilts[i % tilts.length]} />
      ))}
    </span>
  );
}
