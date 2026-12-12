"use client";

/**
 * 2.3.1 관리자 '수업 자료' — 학생 한 명의 CLASS 판서 전체(미공개 포함)를 수업 날짜별로.
 * CLASS에 들어가지 않고 미리보기, PDF 받기, 개별·일괄 공개, 다시 공개, 공개 취소.
 * 학생 상세 탭(전체)과 수업 리포트 화면(lessonId, 그 수업만)에서 같이 써요.
 * 공개는 언제나 선생님이 누를 때만 — 자동으로 공개하지 않아요. 공개 규칙은 CLASS 마무리와 같아요(서버 publish_board_version).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { adminBoards, type AdminBoardItem, type AdminBoardLesson, type AdminBoardState, type PendingBoards } from "@/lib/v2/api";
import type { Ink, LayoutItem } from "@/lib/class/api";
import { downloadBytes, exportBoardPdf, loadBase, type Base } from "@/lib/class/pdf";
import { HandBox, type BoxState } from "@/components/v2/hand";
import { lessonDayLabel } from "@/components/v2/class-boards";

export async function loadAdminBoard(boardId: number, versionId?: number | null) {
  const pv = await adminBoards.preview(boardId, versionId);
  let base: Base = { kind: "none" };
  if (pv.has_base) {
    const res = await fetch(adminBoards.baseUrl(boardId, versionId), { credentials: "include" });
    if (!res.ok) throw new Error("판서 원본을 받지 못했어요.");
    base = await loadBase(await res.arrayBuffer(), res.headers.get("content-type") || "application/pdf");
  }
  return { pv, base, layout: pv.snapshot.layout as unknown as LayoutItem[], pages: pv.snapshot.pages as unknown as Record<string, Ink> };
}

export async function downloadAdminBoard(boardId: number, versionId?: number | null, name?: string) {
  const { pv, base, layout, pages } = await loadAdminBoard(boardId, versionId);
  downloadBytes(await exportBoardPdf(base, layout, pages), `${name || pv.title} 판서`);
}

export function adminBoardHref(boardId: number, versionId?: number | null): string {
  return `/v2/teacher/boards/${boardId}${versionId ? `?version=${versionId}` : ""}`;
}

const STATE: Record<AdminBoardState, { label: string; box: BoxState; color: string }> = {
  unpublished: { label: "미공개", box: "empty", color: "#B33F00" },
  published: { label: "공개 완료", box: "checked", color: "#1E6B3A" },
  changed: { label: "공개 후 수정됨", box: "attention", color: "#8F5A00" },
};

function StateTag({ it }: { it: AdminBoardItem }) {
  const s = STATE[it.state];
  const label = it.state === "unpublished" && it.cancelled_version ? "공개 취소됨" : s.label;
  return (
    <span className="inline-flex flex-none items-center gap-[5px] text-[14px] font-semibold" style={{ color: s.color }}>
      <HandBox state={s.box} size={18} />
      {label}
    </span>
  );
}

const keyOf = (g: AdminBoardLesson, it: AdminBoardItem) => `${g.session_id}:${it.board_id}`;
const canPublish = (g: AdminBoardLesson, it: AdminBoardItem) => g.session_status !== "live" && it.state !== "published";

export function ClassMaterialsBoard({ studentId, lessonId, compact }: { studentId: number; lessonId?: number | null; compact?: boolean }) {
  const [groups, setGroups] = useState<AdminBoardLesson[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [onlyTodo, setOnlyTodo] = useState(false);

  const load = useCallback(() => {
    adminBoards
      .list(studentId, lessonId)
      .then((gs) => {
        setGroups(gs);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "판서를 불러오지 못했어요."));
  }, [studentId, lessonId]);

  useEffect(() => {
    setGroups(null);
    setPicked(new Set());
    load();
  }, [load]);

  const counts = useMemo(() => {
    const c = { unpublished: 0, changed: 0, published: 0 };
    for (const g of groups ?? []) for (const it of g.items) c[it.state] += 1;
    return c;
  }, [groups]);

  const publishable = useMemo(
    () => (groups ?? []).flatMap((g) => g.items.filter((it) => canPublish(g, it)).map((it) => ({ g, it }))),
    [groups],
  );

  async function run(key: string, job: () => Promise<string | void>) {
    setBusy(key);
    setError("");
    setNotice("");
    try {
      const msg = await job();
      if (msg) setNotice(msg);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy("");
    }
  }

  const publish = (items: { g: AdminBoardLesson; it: AdminBoardItem }[]) =>
    run(items.length === 1 ? `p${keyOf(items[0].g, items[0].it)}` : "bulk", async () => {
      const r = await adminBoards.publish(items.map(({ g, it }) => ({ session_id: g.session_id, board_id: it.board_id })));
      setPicked(new Set());
      return r.message;
    });

  const toggle = (k: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  if (groups === null) return <p className={`text-[15px] text-[#4A4A4A] ${compact ? "" : "mt-6"}`}>{error || "판서를 불러오는 중…"}</p>;

  const shown = onlyTodo ? groups.map((g) => ({ ...g, items: g.items.filter((it) => it.state !== "published") })).filter((g) => g.items.length) : groups;
  const pickedItems = publishable.filter(({ g, it }) => picked.has(keyOf(g, it)));
  const allPicked = publishable.length > 0 && pickedItems.length === publishable.length;

  return (
    <section aria-label="수업 판서" className={compact ? "flex flex-col gap-3" : "mt-6 flex max-w-[960px] flex-col gap-4"}>
      {compact ? (
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="m-0 text-[16px] font-bold">이 수업 판서</h3>
          <Link href={`/v2/teacher/students/${studentId}?tab=materials`} className="text-[14px] text-[#4A4A4A] underline underline-offset-4">
            전체 수업 자료
          </Link>
        </div>
      ) : null}

      {groups.length === 0 ? (
        <p className="m-0 text-[15px] text-[#4A4A4A]">
          {lessonId ? "이 수업에서 쓴 판서가 없어요." : "아직 CLASS에서 쓴 판서가 없어요. 수업 모드에서 판서를 쓰면 여기에 수업 날짜별로 모여요."}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="m-0 text-[15px]">
            미공개 <b>{counts.unpublished}</b> · 공개 후 수정됨 <b>{counts.changed}</b> · 공개 완료 <b>{counts.published}</b>
          </p>
          {!compact ? (
            <label className="flex h-10 items-center gap-2 text-[14px]">
              <input type="checkbox" checked={onlyTodo} onChange={(e) => setOnlyTodo(e.target.checked)} className="h-5 w-5" />
              공개할 것만 보기
            </label>
          ) : null}
          {publishable.length ? (
            <span className="flex flex-wrap items-center gap-2 md:ml-auto">
              <button
                type="button"
                onClick={() => setPicked(allPicked ? new Set() : new Set(publishable.map(({ g, it }) => keyOf(g, it))))}
                className="h-10 rounded-[10px] border border-[#DADADA] bg-white px-3 text-[14px]"
              >
                {allPicked ? "선택 해제" : `공개할 것 모두 선택 (${publishable.length})`}
              </button>
              <button
                type="button"
                disabled={!pickedItems.length || !!busy}
                onClick={() => publish(pickedItems)}
                className="h-10 rounded-[10px] bg-[#1F4FD1] px-4 text-[14px] font-semibold text-white disabled:opacity-40"
              >
                {busy === "bulk" ? "공개하는 중…" : `선택한 ${pickedItems.length}개 공개`}
              </button>
            </span>
          ) : null}
        </div>
      )}

      <p className="m-0 min-h-0 text-[15px] empty:hidden" aria-live="polite">
        {error ? <span className="text-[#B33F00]">{error}</span> : notice ? <span className="text-[#1E8E4E]">{notice}</span> : null}
      </p>

      <div className="flex flex-col gap-6">
        {shown.map((g) => (
          <div key={g.session_id} className="flex flex-col">
            {!compact ? (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b-2 border-black pb-2">
                <h3 className="m-0 text-[17px] font-bold">{lessonDayLabel(g.date)} 수업</h3>
                <span className="text-[14px] text-[#4A4A4A]">{g.lesson_title ?? "지워진 수업 기록"}</span>
                {g.session_status === "live" ? <span className="text-[13px] font-semibold text-[#1F4FD1]">수업 중 · 끝난 뒤 공개할 수 있어요</span> : null}
              </div>
            ) : g.session_status === "live" ? (
              <p className="m-0 text-[13px] font-semibold text-[#1F4FD1]">수업 중이에요. 수업을 끝낸 뒤 공개할 수 있어요.</p>
            ) : null}
            <ul className="m-0 list-none p-0">
              {g.items.map((it) => {
                const k = keyOf(g, it);
                const live = it.live_version;
                const cancelled = it.cancelled_version;
                return (
                  <li key={k} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[#EFEFEF] py-3">
                    <input
                      type="checkbox"
                      aria-label={`${it.title} 선택`}
                      disabled={!canPublish(g, it)}
                      checked={picked.has(k)}
                      onChange={() => toggle(k)}
                      className="h-5 w-5 flex-none disabled:opacity-30"
                    />
                    <span className="flex min-w-[180px] flex-1 flex-col gap-[2px]">
                      <span className="text-[15px] font-semibold">{live?.title ?? it.title}</span>
                      <span className="text-[13px] text-[#5C5C5C]">
                        {[
                          `${it.page_count}쪽`,
                          it.has_base ? null : "백지 판서",
                          it.written_here ? "이 수업에서 필기" : null,
                          it.continued_later ? "다음 수업에서 이어 씀" : null,
                          live ? `${live.version_no}판 공개 중` : null,
                          it.versions.length > 1 ? `판본 ${it.versions.length}개` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <StateTag it={it} />
                    <span className="flex flex-wrap gap-1">
                      <Link href={adminBoardHref(it.board_id)} className="flex h-9 items-center rounded-lg bg-[#F2F2F2] px-3 text-[13px]">
                        미리보기
                      </Link>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => run(`d${k}`, () => downloadAdminBoard(it.board_id, null, live?.title ?? it.title))}
                        className="h-9 rounded-lg bg-[#F2F2F2] px-3 text-[13px] disabled:opacity-50"
                      >
                        {busy === `d${k}` ? "만드는 중…" : "PDF"}
                      </button>
                      {it.state === "unpublished" && cancelled ? (
                        <button type="button" disabled={!!busy} onClick={() => run(`r${k}`, async () => { await adminBoards.republish(cancelled.id); return "다시 공개했어요."; })} className="h-9 rounded-lg bg-[#1F4FD1] px-3 text-[13px] font-semibold text-white disabled:opacity-50">
                          다시 공개
                        </button>
                      ) : null}
                      {canPublish(g, it) ? (
                        <button type="button" disabled={!!busy} onClick={() => publish([{ g, it }])} className={`h-9 rounded-lg px-3 text-[13px] font-semibold disabled:opacity-50 ${cancelled ? "bg-[#F2F2F2]" : "bg-[#1F4FD1] text-white"}`}>
                          {busy === `p${k}` ? "공개하는 중…" : it.state === "changed" ? "새 판본으로 공개" : cancelled ? "지금 상태로 새로 공개" : "공개"}
                        </button>
                      ) : null}
                      {live ? (
                        <button type="button" disabled={!!busy} onClick={() => run(`u${k}`, async () => { await adminBoards.unpublish(live.id); return "공개를 취소했어요. 학생 화면에서 빠졌어요."; })} className="h-9 rounded-lg bg-[#F2F2F2] px-3 text-[13px] disabled:opacity-50">
                          공개 취소
                        </button>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {groups.length ? <p className="m-0 text-[13px] text-[#6A6A6A]">공개하면 지금 상태로 고정돼요. 그 뒤 필기를 더하면 &quot;공개 후 수정됨&quot;으로 바뀌고, 다시 공개하면 새 판본으로 올라가요. 학생은 본인 판서만 보고, 학부모에게는 보이지 않아요.</p> : null}
    </section>
  );
}

/** 관리자 홈: 끝난 수업에서 필기했는데 아직 공개하지 않은 판서 안내. 없으면 아무것도 안 보여요. */
export function PendingBoardsNotice({ refreshKey = 0 }: { refreshKey?: number }) {
  const [data, setData] = useState<PendingBoards | null>(null);
  useEffect(() => {
    adminBoards.pending().then(setData).catch(() => setData(null));
  }, [refreshKey]);
  if (!data || !data.total) return null;
  return (
    <section aria-label="공개하지 않은 판서" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-[#FFF6D6] px-4 py-3">
      <span className="flex items-center gap-2 text-[15px] font-semibold">
        <HandBox state="attention" size={18} />
        아직 공개하지 않은 판서가 {data.total}개 있어요
      </span>
      <span className="flex flex-wrap gap-2">
        {data.students.map((p) => (
          <Link key={p.student_id} href={`/v2/teacher/students/${p.student_id}?tab=materials`} className="flex h-9 items-center rounded-full bg-white px-3 text-[14px] shadow-[inset_0_0_0_1px_#E5D9A8]">
            {p.student_name} {p.count}
          </Link>
        ))}
      </span>
    </section>
  );
}
