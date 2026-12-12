"use client";

/** 수업 중에는 학생 제출본이 먼저 보이고, 오늘 자료와 이력은 탭으로 나눠요. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Candidate, ClassApi, Material, MaterialStatus, Session, SourceKind } from "@/lib/class/api";
import { fetchBytes } from "@/lib/class/api";
import { downloadBytes, mergeToPdf, safeName } from "@/lib/class/pdf";
import { HandArrow, HandBox } from "@/components/v2/hand";

const STATUS: Record<MaterialStatus, { label: string; cls: string }> = {
  planned: { label: "수업 예정", cls: "text-[#4A4A4A]" },
  in_progress: { label: "진행 중", cls: "text-black" },
  done: { label: "완료", cls: "text-[#4A4A4A]" },
  unresolved: { label: "미해결", cls: "text-[#D63A1E]" },
};

/** 자료 상태를 메인 체크리스트와 같은 손그림으로: 예정 □ · 진행 중 → · 완료 ✓ · 미해결 ! */
export function MaterialMark({ status, size = 22 }: { status: MaterialStatus; size?: number }) {
  if (status === "in_progress") return <HandArrow size={size} className="flex-none" />;
  return <HandBox state={status === "done" ? "checked" : status === "unresolved" ? "attention" : "empty"} size={size} className="flex-none" />;
}

type DrawerTab = "submissions" | "today" | "previous" | "other";

function relationKey(c: Candidate) {
  if (c.attempt_id) return `attempt:${c.attempt_id}`;
  if (c.assignment_id) return `assignment:${c.assignment_id}`;
  return `${c.source_kind}:${c.source_id}`;
}

function groupTitle(c: Candidate) {
  return c.subtitle && c.group !== "mock" ? c.subtitle : c.title.split(" · ")[0];
}

function shortDate(value: string | null) {
  if (!value) return "날짜 없음";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "날짜 없음" : `${d.getMonth() + 1}.${d.getDate()}`;
}

export function MaterialsDrawer({
  api,
  session,
  activeId,
  onSession,
  onOpen,
  onClose,
  onPhotoPdf,
  onBlank,
  onExportBoard,
}: {
  api: ClassApi;
  session: Session;
  activeId: number | null;
  onSession: (s: Session) => void;
  onOpen: (m: Material) => void;
  onClose: () => void;
  onPhotoPdf: (preset: Candidate[]) => void;
  onBlank: () => void;
  onExportBoard: (m: Material, download: boolean) => Promise<Uint8Array | null>;
}) {
  const [cands, setCands] = useState<Candidate[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<DrawerTab>("submissions");
  const [assignments, setAssignments] = useState<{ id: number; title: string; kind: "homework" | "mock" | "fixpatch" }[]>([]);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyAssignment, setProxyAssignment] = useState("");
  const [proxyTitle, setProxyTitle] = useState("");
  const [proxySeries, setProxySeries] = useState<"" | "FIX" | "PATCH">("");
  const [proxyPurpose, setProxyPurpose] = useState<"result" | "note">("result");
  const [proxyDate, setProxyDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [proxyFiles, setProxyFiles] = useState<File[]>([]);
  const [mergeSel, setMergeSel] = useState<Set<number>>(new Set());
  const [drag, setDrag] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const proxyRef = useRef<HTMLElement | null>(null);
  const mats = session.materials;
  const writable = session.status !== "wrapped";
  const submissionCandidates = useMemo(() => (cands ?? []).filter((c) => ["homework", "fixpatch", "mock"].includes(c.group)), [cands]);
  const submissionGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const grouped = new Map<string, Candidate[]>();
    for (const c of submissionCandidates) {
      if (q && !`${c.title} ${c.subtitle}`.toLowerCase().includes(q)) continue;
      const key = relationKey(c);
      grouped.set(key, [...(grouped.get(key) ?? []), c]);
    }
    return Array.from(grouped.entries()).map(([key, files]) => ({ key, files: files.sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime()), latest: files.reduce((v, c) => Math.max(v, new Date(c.created_at ?? 0).getTime()), 0) }))
      .sort((a, b) => Number(a.files[0]?.review_state !== "waiting") - Number(b.files[0]?.review_state !== "waiting") || b.latest - a.latest);
  }, [submissionCandidates, search]);
  const references = cands?.filter((c) => c.group === "reference") ?? [];

  useEffect(() => {
    api.candidates().then(setCands).catch((e) => setError(e.message));
  }, [api, session.materials.length]);

  // 서랍을 열어 둔 동안에도 학생이 새로 낸 파일이 바로 보이게 (15초마다·탭으로 돌아올 때)
  useEffect(() => {
    let sig = "";
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      api.candidates().then((list) => {
        const next = list.map((c) => `${c.source_kind}:${c.source_id}:${c.review_state ?? ""}:${c.picked ? 1 : 0}`).join("|");
        if (next !== sig) {
          sig = next;
          setCands(list);
        }
      }).catch(() => undefined);
    };
    const t = setInterval(refresh, 15000);
    const vis = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [api]);

  useEffect(() => {
    api.submissionAssignments().then(setAssignments).catch(() => undefined);
  }, [api]);

  async function submitProxy() {
    if (!proxyFiles.length) { setError("PDF나 사진을 골라 주세요."); return; }
    const result = await run("대리 제출 등록 중…", () => api.proxySubmit(proxyFiles, {
      assignmentId: proxyAssignment ? Number(proxyAssignment) : undefined,
      title: proxyAssignment ? undefined : proxyTitle.trim(),
      series: proxyAssignment ? undefined : proxySeries || undefined,
      submittedAt: new Date(`${proxyDate}T12:00:00+09:00`).toISOString(),
      purpose: proxyPurpose,
    }));
    if (result) {
      setProxyOpen(false); setProxyFiles([]); setProxyTitle("");
      api.candidates().then(setCands).catch((e) => setError(e.message));
      api.submissionAssignments().then(setAssignments).catch(() => undefined);
    }
  }

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError("");
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "처리하지 못했어요.");
    } finally {
      setBusy("");
    }
  }

  const order = (list: Material[]) => list.map((m) => ({ source_kind: m.source_kind, source_id: m.source_id }));

  async function add(c: Candidate) {
    const s = await run("추가하는 중…", () => api.setMaterials([...order(mats), { source_kind: c.source_kind, source_id: c.source_id }]));
    if (s) {
      onSession(s);
      const added = s.materials.find((m) => m.source_kind === c.source_kind && m.source_id === c.source_id);
      if (added) onOpen(added);
    }
  }

  async function removeMat(m: Material) {
    const s = await run("빼는 중…", () => api.setMaterials(order(mats.filter((x) => x.id !== m.id))));
    if (s) onSession(s);
  }

  async function move(from: number, to: number) {
    if (to < 0 || to >= mats.length || from === to) return;
    const list = [...mats];
    const [it] = list.splice(from, 1);
    list.splice(to, 0, it);
    onSession({ ...session, materials: list.map((m, i) => ({ ...m, position: i })) });
    const s = await run("순서 바꾸는 중…", () => api.setMaterials(order(list)));
    if (s) onSession(s);
  }

  async function setStatus(m: Material, status: MaterialStatus) {
    const r = await run("", () => api.patchMaterial(m.id, { status }));
    if (r) onSession({ ...session, materials: mats.map((x) => (x.id === m.id ? r : x)) });
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files);
    const s = await run("올리는 중…", () => api.upload(list));
    if (s) onSession(s);
  }

  function srcOf(m: Material): { kind: SourceKind; id: number } {
    // 판서가 있으면 고정해 둔 원본으로 (제출본이 나중에 지워져도 열려요)
    return m.board_id ? { kind: "board", id: m.board_id } : { kind: m.source_kind, id: m.source_id };
  }

  async function downloadOriginal(m: Material) {
    await run("받는 중…", async () => {
      const s = srcOf(m);
      const { bytes, type } = await fetchBytes(api.sourceUrl(s.kind, s.id));
      const isPdf = type.includes("pdf");
      const blob = new Blob([bytes], { type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = isPdf ? safeName(m.title) : m.title.split(" · ").pop() || "file";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    });
  }

  async function downloadMerged() {
    const chosen = mats.filter((m) => mergeSel.has(m.id));
    if (!chosen.length) return;
    await run("하나의 PDF로 합치는 중…", async () => {
      const inputs = [];
      for (const m of chosen) {
        if (!m.has_base) {
          // 백지 판서는 원본이 없어요 → 필기본을 넣어요
          const bytes = await onExportBoard(m, false);
          if (bytes) inputs.push({ bytes: bytes.slice().buffer as ArrayBuffer, type: "application/pdf" });
          continue;
        }
        const s = srcOf(m);
        const { bytes, type } = await fetchBytes(api.sourceUrl(s.kind, s.id));
        inputs.push({ bytes, type });
      }
      if (inputs.length) downloadBytes(await mergeToPdf(inputs), `${session.student_name} 수업 자료 ${session.lesson?.date ?? ""}`);
    });
  }


  return (
    <aside aria-label="수업 자료" className="pointer-events-auto flex h-full w-[min(460px,94vw)] flex-col border-r border-[#E2E2E2] bg-white shadow-[6px_0_24px_rgba(0,0,0,.10)]">
      <div className="flex items-center justify-between border-b border-[#EEE] px-4 py-3">
        <h2 className="m-0 text-[17px] font-bold">수업 자료</h2>
        <div className="flex items-center gap-1">
        {writable ? <button type="button" onClick={() => setProxyOpen(!proxyOpen)} aria-expanded={proxyOpen} className="min-h-10 rounded-lg px-3 text-[13px] font-semibold underline underline-offset-4">＋ 카톡 제출본 등록</button> : null}
        <button type="button" onClick={onClose} aria-label="자료 닫기 (M)" className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-[#F2F2F2]">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        </div>
      </div>
      <nav aria-label="자료 분류" className="grid grid-cols-4 border-b border-[#E8E8E8] px-2">
        {([["submissions", "학생 제출본"], ["today", "오늘 수업"], ["previous", "지난 판서"], ["other", "기타 자료"]] as [DrawerTab, string][]).map(([key, label]) => <button key={key} type="button" onClick={() => setTab(key)} aria-current={tab === key ? "page" : undefined} className={`min-h-11 border-b-2 px-1 text-[12px] font-semibold ${tab === key ? "border-black text-black" : "border-transparent text-[#777]"}`}>{label}</button>)}
      </nav>
      <div className="flex-1 overflow-y-auto px-4 pb-6">
        {error ? (
          <p role="alert" className="mt-3 rounded-lg bg-[#FFF4EC] px-3 py-2 text-[14px] text-[#B33F00]">
            {error}
          </p>
        ) : null}
        {busy ? <p className="mt-3 text-[14px] text-[#5C5C5C]">{busy}</p> : null}

        {writable ? <section ref={proxyRef} className={`${proxyOpen ? "" : "hidden"} mt-3 border-b border-[#EEE] pb-3`}>
          <h3 className="m-0 text-[14px] font-bold">카톡 제출본 등록</h3>
          {proxyOpen ? <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[#F8F8F6] p-3 text-[13px]">
            <label>과제 연결
              <select value={proxyAssignment} onChange={(e) => setProxyAssignment(e.target.value)} className="mt-1 w-full rounded border border-[#DDD] bg-white p-2">
                <option value="">새 과제 만들기</option>
                {assignments.map((a) => <option key={a.id} value={a.id}>{a.title} · {a.kind}</option>)}
              </select>
            </label>
            {!proxyAssignment ? <div className="flex gap-2"><input aria-label="새 과제 이름" placeholder="새 과제 이름" value={proxyTitle} onChange={(e) => setProxyTitle(e.target.value)} className="min-w-0 flex-1 rounded border border-[#DDD] p-2" /><select aria-label="과제 종류" value={proxySeries} onChange={(e) => setProxySeries(e.target.value as "" | "FIX" | "PATCH")} className="rounded border border-[#DDD] bg-white p-2"><option value="">일반</option><option value="FIX">FIX</option><option value="PATCH">PATCH</option></select></div> : null}
            {assignments.find((a) => a.id === Number(proxyAssignment))?.kind === "mock" ? <label>제출 종류<select value={proxyPurpose} onChange={(e) => setProxyPurpose(e.target.value as "result" | "note")} className="mt-1 w-full rounded border border-[#DDD] bg-white p-2"><option value="result">학생 풀이</option><option value="note">오답노트</option></select></label> : null}
            <label>실제 제출일<input type="date" value={proxyDate} onChange={(e) => setProxyDate(e.target.value)} className="mt-1 w-full rounded border border-[#DDD] p-2" /></label>
            <label onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); setProxyFiles(Array.from(e.dataTransfer.files)); }} className="rounded border border-dashed border-[#AAA] bg-white p-3 text-center">PDF·사진 드래그 또는 여러 개 선택<input type="file" accept="application/pdf,image/*" multiple onChange={(e) => setProxyFiles(Array.from(e.target.files || []))} className="mt-2 block w-full" /></label>
            {proxyFiles.length ? <span>{proxyFiles.length}개 파일 선택</span> : null}
            <button type="button" disabled={!!busy || !proxyFiles.length || (!proxyAssignment && !proxyTitle.trim())} onClick={submitProxy} className="rounded-lg bg-[#171717] px-3 py-2 font-semibold text-white disabled:opacity-40">제출 이력에 등록</button>
          </div> : null}
        </section> : null}

        {tab === "today" ? <section className="mt-3">
          <div className="flex items-center justify-between">
            <h3 className="m-0 text-[14px] font-bold text-[#5C5C5C]">오늘 자료 {mats.length}개</h3>
            {mergeSel.size ? (
              <button type="button" onClick={downloadMerged} className="h-8 rounded-lg bg-[#111] px-3 text-[13px] font-semibold text-white">
                {mergeSel.size}개 합쳐 받기
              </button>
            ) : null}
          </div>
          {!mats.length ? <p className="mt-2 text-[14px] text-[#6A6A6A]">학생 제출본·지난 판서·기타 자료 탭에서 오늘 쓸 자료를 골라 주세요. 아래에서 바로 올리거나 백지 판서도 할 수 있어요.</p> : null}
          <ol className="m-0 mt-2 flex list-none flex-col p-0">
            {mats.map((m, i) => (
              <li
                key={m.id}
                draggable={writable}
                onDragStart={() => setDrag(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (drag !== null) void move(drag, i);
                  setDrag(null);
                }}
                className={`border-b border-[#EFEFEF] py-2 ${m.id === activeId ? "bg-[#FAFAF7] shadow-[inset_3px_0_0_#111]" : ""} ${drag === i ? "opacity-50" : ""}`}
              >
                <div className="flex items-start gap-2">
                  <span className="mt-[1px]" title={STATUS[m.status].label}>
                    <MaterialMark status={m.status} />
                  </span>
                  <button type="button" onClick={() => onOpen(m)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-[15px] font-semibold">{m.title}</span>
                    <span className="mt-[2px] flex flex-wrap items-center gap-1 text-[12px] text-[#6A6A6A]">
                      {m.carried ? <span>지난 수업에서 이어짐 ·</span> : null}
                      {m.has_ink ? <span>필기 있음</span> : null}
                      {m.group === "missing" ? <span>원본 삭제됨 (판서 원본으로 열림)</span> : null}
                    </span>
                  </button>
                  <select
                    aria-label="자료 상태"
                    value={m.status}
                    disabled={!writable}
                    onChange={(e) => setStatus(m, e.target.value as MaterialStatus)}
                    className={`h-7 rounded-md border-0 bg-transparent px-1 text-[13px] font-semibold ${STATUS[m.status].cls}`}
                  >
                    {(Object.keys(STATUS) as MaterialStatus[]).map((k) => (
                      <option key={k} value={k}>
                        {STATUS[k].label}
                      </option>
                    ))}
                  </select>
                </div>
                <details className="mt-1 pl-[30px] text-[12px] text-[#555]">
                  <summary className="min-h-8 cursor-pointer list-none py-1 underline underline-offset-2">더보기</summary>
                  <div className="flex flex-wrap items-center gap-1">
                    <label className="mr-1 flex h-8 items-center gap-1">
                      <input type="checkbox" aria-label={`${m.title} 합쳐 받기에 넣기`} checked={mergeSel.has(m.id)} onChange={(e) => { const n = new Set(mergeSel); if (e.target.checked) n.add(m.id); else n.delete(m.id); setMergeSel(n); }} className="h-4 w-4" />
                      PDF로 합치기
                    </label>
                    <SmallBtn onClick={() => move(i, i - 1)} disabled={!writable || i === 0} label="순서 위로" />
                    <SmallBtn onClick={() => move(i, i + 1)} disabled={!writable || i === mats.length - 1} label="순서 아래로" />
                    {m.has_base ? <SmallBtn onClick={() => downloadOriginal(m)} label="원본 받기" /> : null}
                    {m.board_id ? <SmallBtn onClick={() => run("필기 포함 PDF 만드는 중…", () => onExportBoard(m, true))} label="필기 PDF 받기" /> : null}
                    {writable ? <SmallBtn onClick={() => removeMat(m)} label="오늘 자료에서 제외" /> : null}
                  </div>
                </details>
              </li>
            ))}
          </ol>
        </section> : null}

        {tab === "today" && writable ? (
          <section className="mt-5 flex flex-wrap gap-2">
            <button type="button" onClick={() => fileRef.current?.click()} className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]">
              PDF·사진 올리기
            </button>
            <input ref={fileRef} type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => upload(e.target.files)} />
            <button type="button" onClick={() => onPhotoPdf([])} className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]">
              사진을 PDF로 묶기
            </button>
            <button type="button" onClick={onBlank} className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]">
              백지 판서
            </button>
          </section>
        ) : null}

        {tab === "submissions" ? <section className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="m-0 text-[13px] text-[#6A6A6A]">미확인 과제부터 · 최근 제출 순</p>
            {cands?.length ? <input type="search" aria-label="제출 이력 검색" placeholder="과제 또는 제출본 검색" value={search} onChange={(e) => setSearch(e.target.value)} className="h-9 w-[48%] rounded-md border border-[#DDD] px-2 text-[13px]" /> : null}
          </div>
          {cands === null ? <p className="mt-3 text-[14px] text-[#666]">제출 이력을 불러오는 중…</p> : null}
          {!submissionGroups.length && cands ? <p className="mt-5 text-[14px] text-[#666]">{search.trim() ? "검색한 제출본이 없어요." : "아직 학생 제출본이 없어요."}</p> : null}
          <ul className="m-0 mt-2 list-none p-0">
            {submissionGroups.map(({ key, files }) => {
              const first = files[0];
              const refs = references.filter((r) => (first.assignment_id && r.assignment_id === first.assignment_id) || (first.exam_id && r.exam_id === first.exam_id));
              return <li key={key} className="border-b border-[#EAEAEA] py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="m-0 min-w-0 truncate text-[15px] font-bold">{groupTitle(first)}</h3>
                  <span className="shrink-0 text-[12px] text-[#666]">{shortDate(first.created_at)} · {files.length}개</span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[12px] text-[#777]">
                  <span>{first.review_state === "waiting" ? "미확인" : first.review_state === "checked" ? "확인 완료" : "제출 상태 없음"}</span>
                  {refs.length ? <details className="relative"><summary className="cursor-pointer list-none underline underline-offset-2">시험지·해설</summary><div className="absolute right-0 z-10 mt-1 min-w-44 bg-white p-2 shadow-lg ring-1 ring-black/10">{refs.map((r) => <button key={`${r.source_kind}:${r.source_id}`} type="button" onClick={() => { const m = mats.find((x) => x.source_kind === r.source_kind && x.source_id === r.source_id); m ? onOpen(m) : add(r); }} className="block min-h-10 w-full px-2 text-left text-[13px] hover:bg-[#F5F5F5]">{r.source_kind === "assignment_material" || r.title.includes("시험지") ? "원본 · " : "해설 · "}{r.title.split(" · ").pop()}</button>)}</div></details> : null}
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {files.map((c) => {
                    const k = `${c.source_kind}:${c.source_id}`;
                    const existing = mats.find((m) => m.source_kind === c.source_kind && m.source_id === c.source_id);
                    return <button key={k} type="button" onClick={() => existing ? onOpen(existing) : add(c)} className="group flex min-h-[76px] min-w-0 items-center gap-2 bg-[#F7F7F5] p-1.5 text-left hover:bg-[#EFEFED]">
                      <FileThumb api={api} candidate={c} />
                      <span className="min-w-0"><span className="block truncate text-[12px] font-semibold">{c.title.split(" · ").pop()}</span><span className="mt-1 block text-[11px] text-[#777]">{c.content_type.includes("pdf") ? "PDF" : "사진"} · {shortDate(c.created_at)} · {c.submitted_by === "teacher" ? "대리 등록" : "학생 제출"}</span><span className="block text-[11px] font-semibold">{existing ? "열기" : "열고 판서"}</span></span>
                    </button>;
                  })}
                </div>
                {files.filter((c) => c.content_type.startsWith("image/")).length > 1 ? <button type="button" onClick={() => onPhotoPdf(files.filter((c) => c.content_type.startsWith("image/")))} className="mt-2 min-h-9 text-[12px] font-semibold underline underline-offset-2">사진 {files.filter((c) => c.content_type.startsWith("image/")).length}장 PDF로 묶기</button> : null}
              </li>;
            })}
          </ul>
          {writable ? <button type="button" onClick={() => { setProxyOpen(true); requestAnimationFrame(() => proxyRef.current?.scrollIntoView({ block: "start", behavior: "smooth" })); }} className="mt-4 min-h-10 text-[13px] font-semibold underline underline-offset-4">＋ 카톡 제출본 등록</button> : null}
        </section> : null}

        {tab === "previous" ? <section className="mt-3">
          <h3 className="m-0 text-[14px] font-bold">지난 판서</h3>
          <ul className="m-0 mt-2 list-none p-0">{(cands ?? []).filter((c) => c.group === "previous").map((c) => { const m = mats.find((x) => x.source_kind === c.source_kind && x.source_id === c.source_id); return <li key={`${c.source_kind}:${c.source_id}`} className="flex items-center gap-2 border-b border-[#EEE] py-2"><FileThumb api={api} candidate={c} /><button type="button" onClick={() => m ? onOpen(m) : add(c)} className="min-h-10 min-w-0 flex-1 truncate text-left text-[14px]">{c.title}<span className="ml-2 text-[12px] text-[#777]">{c.subtitle}</span></button></li>; })}</ul>
          {!(cands ?? []).some((c) => c.group === "previous") ? <p className="mt-3 text-[14px] text-[#666]">이어서 쓸 지난 판서가 없어요.</p> : null}
        </section> : null}

        {tab === "other" ? <section className="mt-3">
          <h3 className="m-0 text-[14px] font-bold">직접 올린 자료</h3>
          <ul className="m-0 mt-2 list-none p-0">{(cands ?? []).filter((c) => c.group === "upload").map((c) => { const m = mats.find((x) => x.source_kind === c.source_kind && x.source_id === c.source_id); return <li key={`${c.source_kind}:${c.source_id}`} className="flex items-center gap-2 border-b border-[#EEE] py-2"><FileThumb api={api} candidate={c} /><button type="button" onClick={() => m ? onOpen(m) : add(c)} className="min-h-10 min-w-0 flex-1 truncate text-left text-[14px]">{c.title}<span className="ml-2 text-[12px] text-[#777]">{c.subtitle}</span></button></li>; })}</ul>
          {!(cands ?? []).some((c) => c.group === "upload") ? <p className="mt-3 text-[14px] text-[#666]">수업에서 직접 올린 파일이 없어요.</p> : null}
          {writable ? <div className="mt-5 flex flex-wrap gap-2"><button type="button" onClick={() => fileRef.current?.click()} className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]">PDF·사진 올리기</button><button type="button" onClick={() => onPhotoPdf([])} className="h-10 rounded-[10px] border border-[#DADADA] px-3 text-[14px]">사진을 PDF로 묶기</button><input ref={fileRef} type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => upload(e.target.files)} /></div> : null}
        </section> : null}


      </div>
    </aside>
  );
}

function SmallBtn({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="h-7 rounded-md bg-[#F3F3F3] px-2 text-[12px] text-[#333] disabled:opacity-40">
      {label}
    </button>
  );
}

function FileThumb({ api, candidate }: { api: ClassApi; candidate: Candidate }) {
  const [url, setUrl] = useState("");
  const image = candidate.content_type.startsWith("image/");
  useEffect(() => {
    let live = true;
    let objectUrl = "";
    fetchBytes(api.sourceUrl(candidate.source_kind, candidate.source_id)).then(({ bytes, type }) => {
      if (!live) return;
      if (type.startsWith("image/")) {
        objectUrl = URL.createObjectURL(new Blob([bytes], { type }));
        setUrl(objectUrl);
        return;
      }
      return import("@/lib/class/pdf").then(async ({ loadBase }) => {
        const base = await loadBase(bytes, type);
        if (!live || base.kind !== "pdf") return;
        const page = await base.doc.getPage(1);
        const vp = page.getViewport({ scale: 0.16 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
        if (live) setUrl(canvas.toDataURL("image/jpeg", 0.72));
        await base.doc.destroy();
      });
    }).catch(() => undefined);
    return () => { live = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [api, candidate.source_id, candidate.source_kind]);

  return <span className="flex h-[64px] w-[54px] shrink-0 items-center justify-center overflow-hidden bg-white text-[11px] font-semibold text-[#666] ring-1 ring-inset ring-black/10">
    {/* Authenticated object URLs are already fetched client-side; Next image optimization cannot read them. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {url ? <img src={url} alt="" className={`h-full w-full ${image ? "object-cover" : "object-contain"}`} /> : <span>{image ? "사진" : "PDF"}</span>}
  </span>;
}
