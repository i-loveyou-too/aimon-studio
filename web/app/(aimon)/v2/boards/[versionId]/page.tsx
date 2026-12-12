"use client";

/**
 * 학생 판서 뷰어 — 공개된 내 판서 한 개를 사이트 안에서 봐요 (보기 전용, 내려받기 없음).
 * 같은 수업 판서가 여러 개면 위에서 바꿔 보고, 그 수업 리포트가 있으면 바로 가요.
 */
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useStudentSession } from "@/lib/v2/session";
import type { Ink, LayoutItem } from "@/lib/class/api";
import { BoardViewer, type ViewerData } from "@/components/v2/board-viewer";
import Link from "next/link";
import { BOARDS_TAB_HREF, boardHref, lessonDayLabel, loadVersion } from "@/components/v2/class-boards";
import { classBoards, v2, type ClassBoardVersion } from "@/lib/v2/api";

export default function V2BoardPage() {
  const params = useParams<{ versionId: string }>();
  const router = useRouter();
  const student = useStudentSession();
  const versionId = Number(params.versionId);
  const [lessonId, setLessonId] = useState<number | null>(null);
  const [data, setData] = useState<ViewerData | null>(null);
  const [version, setVersion] = useState<ClassBoardVersion | null>(null);
  const [siblings, setSiblings] = useState<ClassBoardVersion[]>([]);
  const [error, setError] = useState("");
  const [hasReport, setHasReport] = useState(false);

  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get("lesson"));
    setLessonId(Number.isFinite(n) && n > 0 ? n : null);
  }, [versionId]);

  useEffect(() => {
    if (!student) return;
    setData(null);
    setError("");
    loadVersion(student.id, versionId)
      .then(({ snap, base }) => {
        setVersion(snap.version);
        setData({ base, layout: snap.snapshot.layout as unknown as LayoutItem[], pages: snap.snapshot.pages as unknown as Record<string, Ink> });
      })
      .catch((e) => setError(e instanceof Error ? e.message : "수업 자료를 불러오지 못했어요."));
  }, [student, versionId]);

  useEffect(() => {
    if (!student || !lessonId) return;
    classBoards
      .list(student.id, lessonId)
      .then((gs) => setSiblings(gs.flatMap((g) => g.versions)))
      .catch(() => setSiblings([]));
  }, [student, lessonId]);

  // 판서 → 그 수업 리포트 (공개된 리포트가 있을 때만)
  useEffect(() => {
    if (!student || !lessonId) return setHasReport(false);
    v2.lessonReports(student.id)
      .then((rs) => setHasReport(rs.some((r) => r.lesson_id === lessonId)))
      .catch(() => setHasReport(false));
  }, [student, lessonId]);

  if (!student) return null;
  return (
    <BoardViewer
      data={data}
      error={error}
      title={version?.title ?? "수업 자료"}
      subtitle={version?.lesson_date ? `${lessonDayLabel(version.lesson_date)} 수업` : null}
      actions={
        hasReport && lessonId ? (
          <Link href={`/v2/lesson-reports/${lessonId}`} className="flex h-10 flex-none items-center rounded-[10px] border border-[#D6D6D6] px-3 text-[14px] font-semibold">
            수업 리포트
          </Link>
        ) : null
      }
      onBack={() => (window.history.length > 1 ? router.back() : router.push(BOARDS_TAB_HREF))}
      siblings={siblings.map((s) => ({ id: s.id, label: s.title }))}
      currentId={versionId}
      onPick={(id) => router.replace(boardHref(id, lessonId))}
    />
  );
}
