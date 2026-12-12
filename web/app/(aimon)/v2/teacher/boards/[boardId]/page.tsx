"use client";

/** 2.3.1 관리자 판서 미리보기 — CLASS에 들어가지 않고 지금 판서(또는 ?version= 공개본)를 봐요. PDF 받기 가능. */
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useAdminSession } from "@/lib/v2/session";
import { BoardViewer, type ViewerData } from "@/components/v2/board-viewer";
import { downloadBytes, exportBoardPdf } from "@/lib/class/pdf";
import { loadAdminBoard } from "@/components/v2/boards/class-materials-board";
import type { AdminBoardPreview } from "@/lib/v2/api";

export default function V2TeacherBoardPage() {
  const params = useParams<{ boardId: string }>();
  const router = useRouter();
  const admin = useAdminSession();
  const boardId = Number(params.boardId);
  const [data, setData] = useState<ViewerData | null>(null);
  const [pv, setPv] = useState<AdminBoardPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!admin) return;
    const v = Number(new URLSearchParams(window.location.search).get("version")) || null;
    loadAdminBoard(boardId, v)
      .then(({ pv, base, layout, pages }) => {
        setPv(pv);
        setData({ base, layout, pages });
      })
      .catch((e) => setError(e instanceof Error ? e.message : "판서를 불러오지 못했어요."));
  }, [admin, boardId]);

  if (!admin) return null;
  const sub = pv ? (pv.version ? `공개본 ${pv.version.version_no}판 · 학생에게 보이는 그대로` : "지금 판서 · 공개 전 미리보기") : null;
  return (
    <BoardViewer
      data={data}
      error={error}
      title={pv?.title ?? "판서"}
      subtitle={sub}
      onBack={() => (window.history.length > 1 ? router.back() : router.push(pv ? `/v2/teacher/students/${pv.student_id}?tab=materials` : "/v2/teacher"))}
      actions={
        <button
          type="button"
          disabled={!data || busy}
          onClick={async () => {
            if (!data || !pv) return;
            setBusy(true);
            try {
              downloadBytes(await exportBoardPdf(data.base, data.layout, data.pages), `${pv.title} 판서`);
            } catch (e) {
              setError(e instanceof Error ? e.message : "내려받지 못했어요.");
            } finally {
              setBusy(false);
            }
          }}
          className="h-10 flex-none rounded-[10px] bg-black px-3 text-[14px] font-semibold text-white disabled:opacity-50 sm:px-4"
        >
          {busy ? "만드는 중…" : "PDF 받기"}
        </button>
      }
    />
  );
}
