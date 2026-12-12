"use client";

/**
 * 수업 종료 → 마무리 → 확인 후 공개. 같은 탭 안에서, 관리자 화면으로 가지 않아요.
 * 리포트 칸은 2.1 수업 마무리와 같은 곳에 저장돼요 (따로 관리하지 않음). 비공개 메모는 이 화면에 없어요 —
 * 필요하면 관리자 화면의 수업 마무리에서 써 주세요.
 * 자동 저장은 선생님만 보는 초안이고, 학생에게는 '확인 후 공개'를 눌러야 보여요.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClassApi, Report, Wrapup } from "@/lib/class/api";
import { HandArrow, HandBox } from "@/components/v2/hand";

type Step = "summary" | "confirm" | "done";

export function EndScreen({ minutes, materials, unresolved, onWrapup, onBack, busy }: { minutes: number; materials: number; unresolved: number; onWrapup: () => void; onBack: () => void; busy?: boolean }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F6F6F4] p-6">
      <div className="w-[min(520px,100%)] rounded-3xl bg-white p-8 text-center shadow-[0_8px_30px_rgba(0,0,0,.08)]">
        <p className="m-0 text-[15px] text-[#6A6A6A]">AIMON CLASS</p>
        <h1 className="m-0 mt-2 text-[28px] font-bold tracking-[-0.03em]">수업이 끝났어요</h1>
        <div className="mt-6 grid grid-cols-3 gap-2">
          <Stat label="수업 시간" value={`${minutes}분`} />
          <Stat label="진행 자료" value={`${materials}개`} />
          <Stat label="미해결" value={`${unresolved}개`} />
        </div>
        <div className="mt-8 flex flex-col gap-2">
          <button type="button" onClick={onWrapup} disabled={busy} className="h-14 rounded-2xl bg-[#111] text-[17px] font-semibold text-white disabled:opacity-50">
            수업 마무리
          </button>
          <button type="button" onClick={onBack} disabled={busy} className="h-12 rounded-2xl text-[15px] text-[#333] hover:bg-[#F2F2F2]">
            수업으로 돌아가기
          </button>
        </div>
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-[#F6F6F4] px-2 py-4">
      <p className="m-0 text-[13px] text-[#6A6A6A]">{label}</p>
      <p className="m-0 mt-1 text-[26px] font-bold">{value}</p>
    </div>
  );
}

const FIELDS: [keyof Report, string, string][] = [
  ["topics", "오늘 수업", "오늘 진행한 내용"],
  ["good", "잘한 점", ""],
  ["fix", "보완할 점", ""],
  ["next_prep", "다음 수업 준비", "다음 수업에서 보완할 부분"],
];

export function WrapupView({ api, studentName, onBack }: { api: ClassApi; studentName: string; onBack: () => void }) {
  const [w, setW] = useState<Wrapup | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [pick, setPick] = useState<Record<number, boolean>>({});
  const [titles, setTitles] = useState<Record<number, string>>({});
  const [publishReport, setPublishReport] = useState(true);
  const [step, setStep] = useState<Step>("summary");
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "error">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const x = await api.wrapup();
    setW(x);
    setReport((r) => r ?? x.report);
    setPick((p) => (Object.keys(p).length ? p : Object.fromEntries(x.boards.map((b) => [b.board_id, b.written_this_session && b.changed_since_publish]))));
    setTitles((t) => (Object.keys(t).length ? t : Object.fromEntries(x.boards.map((b) => [b.board_id, b.title]))));
    if (x.session.status === "wrapped") setStep((s) => (s === "summary" ? "done" : s));
  }, [api]);

  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);

  function edit(next: Report) {
    setReport(next);
    if (!w?.session.lesson) return;
    setSaveState("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        await api.saveWrapup(next);
        setSaveState("saved");
      } catch {
        setSaveState("error");
      }
    }, 700);
  }

  async function publish() {
    if (!w || !report) return;
    setBusy(true);
    setError("");
    try {
      const boards = w.boards.filter((b) => pick[b.board_id]).map((b) => ({ board_id: b.board_id, title: titles[b.board_id] }));
      const r = await api.publish({ report: w.session.lesson ? report : null, publish_report: publishReport, boards });
      setMessage(r.message);
      setStep("done");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "공개하지 못했어요.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleVersion(id: number, unpublished: boolean) {
    setError("");
    try {
      if (unpublished) await api.republish(id);
      else await api.unpublish(id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "바꾸지 못했어요.");
    }
  }

  if (!w || !report) {
    return <main className="flex min-h-screen items-center justify-center text-[16px] text-[#5C5C5C]">{error || "불러오는 중…"}</main>;
  }
  const chosen = w.boards.filter((b) => pick[b.board_id]);

  return (
    <main className="min-h-screen bg-[#F6F6F4] px-4 py-8">
      <div className="mx-auto flex w-[min(760px,100%)] flex-col gap-5">
        <header className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="m-0 text-[14px] text-[#6A6A6A]">
              {studentName} 학생 · {w.session.lesson ? `${w.session.lesson.date} ${w.session.lesson.title}` : "수업 기록"}
            </p>
            <h1 className="m-0 mt-1 text-[26px] font-bold tracking-[-0.03em]">{step === "done" ? "공개했어요" : "수업 마무리"}</h1>
          </div>
          {step !== "done" ? (
            <button type="button" onClick={onBack} className="h-10 rounded-xl px-3 text-[14px] hover:bg-white">
              수업으로 돌아가기
            </button>
          ) : null}
        </header>

        {error ? (
          <p role="alert" className="m-0 rounded-xl bg-[#FFF4EC] px-4 py-3 text-[15px] text-[#B33F00]">
            {error}
          </p>
        ) : null}

        <section className="grid grid-cols-3 gap-2">
          <Stat label="수업 시간" value={`${w.duration_minutes}분`} />
          <Stat label="진행 자료" value={`${w.materials_done.length + w.materials_in_progress.length}개`} />
          <Stat label="미해결" value={`${w.unresolved_open.length}개`} />
        </section>

        {step === "summary" ? (
          <>
            <Card title="진행한 자료">
              {[...w.materials_done.map((t) => [t, "완료"]), ...w.materials_in_progress.map((t) => [t, "진행 중"])].map(([t, s]) => (
                <p key={t + s} className="m-0 flex items-center gap-2 py-1 text-[15px]">
                  {s === "완료" ? <HandBox state="checked" size={20} className="flex-none" /> : <HandArrow size={20} className="flex-none" />}
                  <span className="min-w-0 flex-1 truncate">{t}</span>
                  <span className="shrink-0 text-[13px] text-[#6A6A6A]">{s}</span>
                </p>
              ))}
              {!w.materials_done.length && !w.materials_in_progress.length ? <p className="m-0 text-[14px] text-[#6A6A6A]">표시한 자료가 없어요.</p> : null}
              {w.unresolved_open.length ? (
                <div className="mt-3 border-t border-[#EEE] pt-3">
                  <p className="m-0 text-[13px] font-semibold text-[#D63A1E]">다음 수업으로 넘어가는 미해결</p>
                  {w.unresolved_open.map((u) => (
                    <p key={u.id} className="m-0 py-[2px] text-[14px]">
                      {u.board_title} · {u.question_no ? `${u.question_no}번` : u.page_label}
                      {u.memo ? <span className="text-[#6A6A6A]"> — {u.memo}</span> : null}
                    </p>
                  ))}
                </div>
              ) : null}
            </Card>

            <Card title="학생에게 공개할 판서 자료">
              {w.boards.length === 0 ? <p className="m-0 text-[14px] text-[#6A6A6A]">이번 수업에서 쓴 판서가 없어요.</p> : null}
              {w.boards.map((b) => (
                <label key={b.board_id} className="flex items-center gap-3 border-b border-[#F2F2F2] py-2 last:border-0">
                  <input type="checkbox" checked={!!pick[b.board_id]} onChange={(e) => setPick({ ...pick, [b.board_id]: e.target.checked })} className="h-5 w-5" />
                  <span className="min-w-0 flex-1">
                    <input
                      aria-label="학생에게 보일 이름"
                      value={titles[b.board_id] ?? b.title}
                      onChange={(e) => setTitles({ ...titles, [b.board_id]: e.target.value })}
                      className="h-9 w-full rounded-lg border border-transparent px-2 text-[15px] font-semibold hover:border-[#E2E2E2] focus:border-[#111]"
                    />
                    <span className="block px-2 text-[13px] text-[#6A6A6A]">
                      필기본 {b.page_count}p
                      {b.published_versions ? ` · 이미 공개한 판본 ${b.published_versions}개${b.changed_since_publish ? " (그 뒤 바뀜 — 공개하면 새 판본)" : " (바뀐 것 없음)"}` : ""}
                      {!b.written_this_session ? " · 이번 수업에서 쓰지 않음" : ""}
                    </span>
                  </span>
                </label>
              ))}
            </Card>

            <Card title="수업 피드백" aside={saveState === "saving" ? "저장 중…" : saveState === "saved" ? "임시 저장됨 (학생에게 안 보여요)" : saveState === "error" ? "저장 실패 — 다시 시도해요" : ""}>
              {!w.session.lesson ? (
                <p className="m-0 text-[14px] text-[#6A6A6A]">수업 기록이 지워져서 리포트는 쓸 수 없어요. 판서만 공개할 수 있어요.</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {FIELDS.map(([k, label, ph]) => (
                    <label key={k} className="flex flex-col gap-1 text-[14px] font-semibold">
                      {label}
                      <textarea
                        value={(report[k] as string) ?? ""}
                        placeholder={ph}
                        onChange={(e) => edit({ ...report, [k]: e.target.value })}
                        rows={k === "topics" ? 2 : 3}
                        className="rounded-xl border border-[#DADADA] px-3 py-2 text-[15px] font-normal"
                      />
                    </label>
                  ))}
                  <div className="flex items-center gap-2 text-[14px] font-semibold">
                    이해도
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={report.understanding === n}
                        onClick={() => edit({ ...report, understanding: report.understanding === n ? null : n })}
                        className={`h-9 w-9 rounded-full text-[15px] ${report.understanding === n ? "bg-[#111] text-white" : "bg-white ring-1 ring-[#DADADA]"}`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <p className="m-0 text-[13px] font-normal text-[#6A6A6A]">비공개 메모·숙제는 관리자 화면의 수업 마무리에서 써요. 이 화면에는 나오지 않아요.</p>
                </div>
              )}
            </Card>

            <div className="flex justify-end">
              <button type="button" onClick={() => setStep("confirm")} className="h-14 rounded-2xl bg-[#111] px-6 text-[17px] font-semibold text-white">
                확인 후 공개
              </button>
            </div>
          </>
        ) : null}

        {step === "confirm" ? (
          <Card title="학생에게 이렇게 보여요">
            <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[15px]">
              {w.session.lesson ? (
                <li className="flex items-center gap-3">
                  <input id="pr" type="checkbox" checked={publishReport} onChange={(e) => setPublishReport(e.target.checked)} className="h-5 w-5" />
                  <label htmlFor="pr">
                    수업 리포트 {publishReport ? "공개" : "저장만 (공개 안 함)"}
                    <span className="block text-[13px] text-[#6A6A6A]">{[report.topics, report.good].filter(Boolean).join(" · ").slice(0, 80) || "내용 없음"}</span>
                  </label>
                </li>
              ) : null}
              {chosen.map((b) => (
                <li key={b.board_id}>
                  판서 · <b>{titles[b.board_id] || b.title}</b> <span className="text-[#6A6A6A]">({b.page_count}p, 지금 상태로 고정돼요)</span>
                </li>
              ))}
              {!chosen.length ? <li className="text-[#6A6A6A]">공개할 판서를 고르지 않았어요.</li> : null}
            </ul>
            <p className="m-0 mt-3 text-[13px] text-[#6A6A6A]">공개한 판서는 이후 필기를 더해도 바뀌지 않아요. 고쳐서 다시 공개하면 새 판본으로 올라가요.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setStep("summary")} className="h-12 rounded-xl px-4 text-[15px] hover:bg-[#F2F2F2]">
                고치기
              </button>
              <button type="button" onClick={publish} disabled={busy} className="h-12 rounded-xl bg-[#1F4FD1] px-6 text-[16px] font-semibold text-white disabled:opacity-50">
                {busy ? "공개하는 중…" : "공개하기"}
              </button>
            </div>
          </Card>
        ) : null}

        {step === "done" ? (
          <>
            {message ? <p className="m-0 rounded-xl bg-[#E3F5EA] px-4 py-3 text-[15px] text-[#0F6B3A]">{message}</p> : null}
            <Card title="학생 판서 모아보기에 올라간 판서">
              {w.versions.length === 0 ? <p className="m-0 text-[14px] text-[#6A6A6A]">아직 없어요.</p> : null}
              {w.versions.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-2 border-b border-[#F2F2F2] py-2 last:border-0">
                  <span className="min-w-0 text-[15px]">
                    <span className={v.unpublished_at ? "text-[#9A9A9A] line-through" : "font-semibold"}>{v.title}</span>
                    <span className="block text-[13px] text-[#6A6A6A]">
                      {v.lesson_date ?? ""} · {v.version_no}판 · {v.page_count}p{v.replaced ? " · 새 판본으로 바뀜" : v.unpublished_at ? " · 공개 취소됨" : ""}
                    </span>
                  </span>
                  {!v.replaced ? (
                    <button type="button" onClick={() => toggleVersion(v.id, !!v.unpublished_at)} className="h-9 shrink-0 rounded-lg bg-[#F2F2F2] px-3 text-[13px]">
                      {v.unpublished_at ? "다시 공개" : "공개 취소"}
                    </button>
                  ) : null}
                </div>
              ))}
            </Card>
            <p className="m-0 text-center text-[14px] text-[#6A6A6A]">이 탭은 닫아도 돼요. 관리자 화면은 그대로 열려 있어요.</p>
          </>
        ) : null}
      </div>
    </main>
  );
}

function Card({ title, aside, children }: { title: string; aside?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,.06)]">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="m-0 text-[16px] font-bold">{title}</h2>
        {aside ? <span className="text-[12px] text-[#6A6A6A]">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}
