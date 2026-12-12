"use client";

/**
 * 제출 사진 여러 장 → PDF 하나. 순서 바꾸기(끌기 또는 ←→), 회전, 빼기. 원본 사진은 그대로 두고
 * 새 PDF를 수업 자료로 추가해요.
 */
import { useEffect, useRef, useState } from "react";
import type { Candidate, ClassApi, Session } from "@/lib/class/api";
import { fetchBytes } from "@/lib/class/api";
import { photosToPdf } from "@/lib/class/pdf";

type Photo = { id: string; name: string; bytes: ArrayBuffer; type: string; url: string; rotate: 0 | 90 | 180 | 270 };

export function PhotoPdfDialog({
  api,
  preset,
  onDone,
  onClose,
}: {
  api: ClassApi;
  preset: Candidate[];
  onDone: (s: Session) => void;
  onClose: () => void;
}) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [title, setTitle] = useState(() => {
    const t = preset[0]?.subtitle || preset[0]?.title.split(" · ")[0];
    return t ? `${t} 사진` : "제출 사진";
  });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [drag, setDrag] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!preset.length) return;
      setBusy("사진을 불러오는 중…");
      try {
        const list: Photo[] = [];
        for (const c of preset) {
          const { bytes, type } = await fetchBytes(api.sourceUrl(c.source_kind, c.source_id));
          const url = URL.createObjectURL(new Blob([bytes], { type }));
          urls.current.push(url);
          list.push({ id: `${c.source_kind}:${c.source_id}`, name: c.title, bytes, type, url, rotate: 0 });
        }
        if (alive) setPhotos(list);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "사진을 불러오지 못했어요.");
      } finally {
        if (alive) setBusy("");
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, preset]);

  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  async function addFiles(files: FileList | null) {
    if (!files) return;
    const list: Photo[] = [];
    for (const f of Array.from(files)) {
      if (!f.type.startsWith("image/")) continue;
      const bytes = await f.arrayBuffer();
      const url = URL.createObjectURL(f);
      urls.current.push(url);
      list.push({ id: `f${Date.now()}${Math.random()}`, name: f.name, bytes, type: f.type, url, rotate: 0 });
    }
    setPhotos((p) => [...p, ...list]);
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= photos.length) return;
    const l = [...photos];
    const [x] = l.splice(from, 1);
    l.splice(to, 0, x);
    setPhotos(l);
  }

  async function make() {
    if (!photos.length) return;
    setBusy("PDF 만드는 중…");
    setError("");
    try {
      const bytes = await photosToPdf(photos.map((p) => ({ bytes: p.bytes, type: p.type, rotate: p.rotate })));
      if (bytes.length > 20 * 1024 * 1024) throw new Error("PDF가 20MB를 넘어요. 사진을 나눠서 만들어 주세요.");
      const name = (title.trim() || "제출 사진").slice(0, 80);
      const file = new File([bytes as BlobPart], `${name}.pdf`, { type: "application/pdf" });
      onDone(await api.upload([file], "images_pdf", name));
    } catch (e) {
      setError(e instanceof Error ? e.message : "PDF를 만들지 못했어요.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="사진을 PDF로" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[92vh] w-[min(860px,100%)] flex-col rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#EEE] px-5 py-4">
          <h2 className="m-0 text-[18px] font-bold">사진을 PDF 하나로</h2>
          <button type="button" onClick={onClose} className="h-10 rounded-lg px-3 text-[15px] hover:bg-[#F2F2F2]">
            닫기
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3 px-5 pt-4">
          <label className="flex items-center gap-2 text-[15px]">
            이름
            <input value={title} onChange={(e) => setTitle(e.target.value)} className="h-10 w-[260px] rounded-lg border border-[#DADADA] px-3" />
          </label>
          <button type="button" onClick={() => fileRef.current?.click()} className="h-10 rounded-lg border border-[#DADADA] px-3 text-[14px]">
            이 기기에서 사진 더하기
          </button>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e.target.files)} />
          <span className="text-[13px] text-[#6A6A6A]">끌어서 순서를 바꿀 수 있어요.</span>
        </div>
        {error ? (
          <p role="alert" className="mx-5 mt-3 rounded-lg bg-[#FFF4EC] px-3 py-2 text-[14px] text-[#B33F00]">
            {error}
          </p>
        ) : null}
        <ol className="m-0 grid flex-1 list-none grid-cols-2 gap-3 overflow-y-auto p-5 sm:grid-cols-3 md:grid-cols-4">
          {photos.map((p, i) => (
            <li
              key={p.id}
              draggable
              onDragStart={() => setDrag(i)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (drag !== null) move(drag, i);
                setDrag(null);
              }}
              className={`flex flex-col gap-2 rounded-xl border border-[#E6E6E6] p-2 ${drag === i ? "opacity-50" : ""}`}
            >
              <div className="flex aspect-[3/4] items-center justify-center overflow-hidden rounded-lg bg-[#F4F4F4]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={`${i + 1}번째 사진`} className="max-h-full max-w-full object-contain transition-transform" style={{ transform: `rotate(${p.rotate}deg)` }} />
              </div>
              <div className="flex items-center justify-between text-[13px]">
                <b>{i + 1}</b>
                <span className="flex gap-1">
                  <Mini label="앞으로" onClick={() => move(i, i - 1)} disabled={i === 0} text="←" />
                  <Mini label="뒤로" onClick={() => move(i, i + 1)} disabled={i === photos.length - 1} text="→" />
                  <Mini
                    label="오른쪽으로 돌리기"
                    onClick={() => setPhotos(photos.map((x, j) => (j === i ? { ...x, rotate: (((x.rotate + 90) % 360) as Photo["rotate"]) } : x)))}
                    text="↻"
                  />
                  <Mini label="빼기" onClick={() => setPhotos(photos.filter((_, j) => j !== i))} text="✕" />
                </span>
              </div>
            </li>
          ))}
          {!photos.length && !busy ? <li className="col-span-full py-10 text-center text-[15px] text-[#6A6A6A]">사진을 더해 주세요.</li> : null}
        </ol>
        <div className="flex items-center justify-between border-t border-[#EEE] px-5 py-4">
          <span className="text-[14px] text-[#5C5C5C]">{busy || `${photos.length}장`}</span>
          <button type="button" onClick={make} disabled={!photos.length || !!busy} className="h-11 rounded-xl bg-[#111] px-5 text-[15px] font-semibold text-white disabled:opacity-40">
            PDF 만들어 자료에 넣기
          </button>
        </div>
      </div>
    </div>
  );
}

function Mini({ label, text, onClick, disabled }: { label: string; text: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="h-8 w-8 rounded-md bg-[#F2F2F2] text-[15px] disabled:opacity-30">
      {text}
    </button>
  );
}
