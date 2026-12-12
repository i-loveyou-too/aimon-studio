"use client";

import { useEffect, useMemo, useState } from "react";
import { STICKERS, type StickerDef } from "@/lib/class/stickers";
import { drawItem } from "@/lib/class/ink";

function Preview({ sticker }: { sticker: StickerDef }) {
  const ref = (node: HTMLCanvasElement | null) => {
    if (!node) return;
    const ctx = node.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, node.width, node.height);
    drawItem(ctx, { id: "preview", t: "sticker", at: [4, 5], size: 28, rot: 0,
      c: sticker.color, text: sticker.text, motif: sticker.motif });
  };
  return <canvas ref={ref} width={300} height={39} className="h-[39px] w-full" aria-hidden="true" />;
}

export function StickerPalette({ onInsert, onClose }: { onInsert: (sticker: StickerDef) => void; onClose: () => void }) {
  const [category, setCategory] = useState("전체");
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [customColor, setCustomColor] = useState("#D52B32");
  const [customMotif, setCustomMotif] = useState("star");
  const [customDefs, setCustomDefs] = useState<StickerDef[]>([]);
  useEffect(() => {
    try {
      setFavorites(JSON.parse(localStorage.getItem("aimon-sticker-favorites") || "[]"));
      setRecent(JSON.parse(localStorage.getItem("aimon-sticker-recent") || "[]"));
      setCustomDefs(JSON.parse(localStorage.getItem("aimon-sticker-custom") || "[]"));
    } catch { /* ignore damaged local preferences */ }
  }, []);
  const list = useMemo(() => [...STICKERS, ...customDefs].filter((s) =>
    (category === "전체" || s.category === category || category === "즐겨찾기" && favorites.includes(s.text) || category === "최근" && recent.includes(s.text)) &&
    s.text.toLowerCase().includes(query.trim().toLowerCase()),
  ).sort((a, b) => category === "최근" ? recent.indexOf(a.text) - recent.indexOf(b.text) : 0), [category, customDefs, favorites, recent, query]);
  const insert = (s: StickerDef) => {
    if (!STICKERS.some((x) => x.text === s.text)) {
      const nextCustom = [s, ...customDefs.filter((x) => x.text !== s.text)].slice(0, 50);
      setCustomDefs(nextCustom);
      localStorage.setItem("aimon-sticker-custom", JSON.stringify(nextCustom));
    }
    const next = [s.text, ...recent.filter((x) => x !== s.text)].slice(0, 20);
    setRecent(next);
    localStorage.setItem("aimon-sticker-recent", JSON.stringify(next));
    onInsert(s);
  };
  const favorite = (name: string) => {
    const next = favorites.includes(name) ? favorites.filter((x) => x !== name) : [...favorites, name];
    setFavorites(next);
    localStorage.setItem("aimon-sticker-favorites", JSON.stringify(next));
  };
  return <section role="dialog" aria-label="AIMON 손그림 스티커" className="pointer-events-auto absolute bottom-[76px] right-4 z-30 flex max-h-[min(68vh,620px)] w-[min(370px,92vw)] flex-col overflow-hidden rounded-2xl border border-[#D9D9D9] bg-white shadow-[0_12px_40px_rgba(0,0,0,.18)]">
    <div className="flex items-center justify-between border-b border-[#EEE] px-4 py-3"><h2 className="m-0 text-[16px] font-bold">AIMON 손그림 스티커</h2><button type="button" aria-label="스티커 닫기" onClick={onClose} className="rounded px-2 py-1 text-[14px]">닫기</button></div>
    <div className="flex flex-wrap gap-1 px-3 pt-3">{["전체", "기본", "피드백", "수학", "즐겨찾기", "최근"].map((c) => <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)} className={`rounded-lg px-2 py-1 text-[12px] ${category === c ? "bg-[#171717] text-white" : "bg-[#F3F3F3]"}`}>{c}</button>)}</div>
    <input type="search" aria-label="스티커 검색" placeholder="문구 검색" value={query} onChange={(e) => setQuery(e.target.value)} className="mx-3 mt-3 h-9 rounded-lg border border-[#DDD] px-3 text-[13px]" />
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2"><div className="grid grid-cols-1 gap-1">{list.map((s) => <div key={s.text} className="flex items-center gap-1 rounded-lg border border-[#EEE] bg-white hover:bg-[#FAFAFA]"><button type="button" aria-label={`${s.text} 삽입`} onClick={() => insert(s)} className="min-w-0 flex-1 px-2 text-left"><Preview sticker={s} /></button><button type="button" aria-label={`${s.text} 즐겨찾기`} aria-pressed={favorites.includes(s.text)} onClick={() => favorite(s.text)} className="px-2 text-[20px] text-[#D52B32]">{favorites.includes(s.text) ? "♥" : "♡"}</button></div>)}</div></div>
    <div className="border-t border-[#EEE] p-3"><label className="block text-[12px] font-semibold">나만의 문구</label><div className="mt-1 flex gap-1"><input maxLength={30} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="예: 계산 다시!" aria-label="사용자 지정 문구" className="min-w-0 flex-1 rounded border border-[#DDD] px-2 text-[13px]" /><select value={customMotif} onChange={(e) => setCustomMotif(e.target.value)} aria-label="손그림" className="rounded border border-[#DDD] text-[12px]">{["star", "pencil", "note", "heart", "graph", "box", "arrow"].map((m) => <option key={m} value={m}>{m}</option>)}</select><input type="color" value={customColor} onChange={(e) => setCustomColor(e.target.value)} aria-label="스티커 색" className="h-9 w-9" /><button type="button" disabled={!custom.trim()} onClick={() => insert({ text: custom.trim(), motif: customMotif, color: customColor, category: "피드백" })} className="rounded bg-[#171717] px-2 text-[12px] font-semibold text-white disabled:opacity-40">삽입</button></div></div>
  </section>;
}
