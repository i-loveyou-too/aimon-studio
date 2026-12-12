/**
 * 수업 탭 전체 화면.
 *
 * 브라우저(특히 Chrome)는 보안상 파일 선택 창을 열거나, 파일을 내려받거나, 새 창을 열면 전체 화면을 스스로 풀어요.
 * 웹 페이지가 막을 수는 없어서, 선생님이 켜 둔 전체 화면이 "의도치 않게" 풀렸는지 기억해 두고
 * 다음 터치·클릭 한 번(또는 F 키)으로 바로 돌아갈 수 있게 해요.
 * Chrome에서는 Esc 키를 잠가서(길게 눌러야 해제) 서랍·패널을 닫으려고 Esc를 눌렀다가 전체 화면이 풀리지 않게 해요.
 */

type FsDoc = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type KeyboardLock = { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void };

export function isFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  const d = document as FsDoc;
  return Boolean(d.fullscreenElement || d.webkitFullscreenElement);
}

export function fullscreenSupported(): boolean {
  if (typeof document === "undefined") return false;
  const el = document.documentElement as FsEl;
  return Boolean(el.requestFullscreen || el.webkitRequestFullscreen);
}

/** lockEsc: 수업 탭은 Esc 잠금(기본), 학생 자료 뷰어는 Esc로 바로 나갈 수 있게 false. */
export async function enterFullscreen({ lockEsc = true }: { lockEsc?: boolean } = {}): Promise<boolean> {
  if (isFullscreen()) return true;
  const el = document.documentElement as FsEl;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
    else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
    else return false;
  } catch {
    return false;
  }
  if (!lockEsc) return true;
  try {
    const kb = (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
    await kb?.lock?.(["Escape"]);
  } catch {
    /* Esc 잠금은 Chrome 전용 — 없어도 괜찮아요 */
  }
  return true;
}

export async function exitFullscreen(): Promise<void> {
  try {
    (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard?.unlock?.();
  } catch {
    /* noop */
  }
  const d = document as FsDoc;
  try {
    if (d.fullscreenElement) await d.exitFullscreen();
    else if (d.webkitFullscreenElement) await d.webkitExitFullscreen?.();
  } catch {
    /* already out */
  }
}

export function onFullscreenChange(cb: () => void): () => void {
  document.addEventListener("fullscreenchange", cb);
  document.addEventListener("webkitfullscreenchange", cb);
  return () => {
    document.removeEventListener("fullscreenchange", cb);
    document.removeEventListener("webkitfullscreenchange", cb);
  };
}

// 파일 선택 창·내려받기 직전에 표시해 두면, 바로 뒤에 풀린 전체 화면은 "브라우저가 푼 것"으로 보고 다시 켜 줘요.
let riskAt = 0;

export function markFullscreenRisk(): void {
  riskAt = Date.now();
}

export function lostByBrowser(): boolean {
  if (Date.now() - riskAt < 4000) return true;
  return typeof document !== "undefined" && !document.hasFocus();
}
