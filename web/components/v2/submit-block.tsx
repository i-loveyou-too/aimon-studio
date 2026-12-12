"use client";

import { ChangeEvent, useState } from "react";
import Link from "next/link";
import { materials, mock, v2, type Assignment } from "@/lib/v2/api";
import { dueText } from "@/lib/v2/format";
import { STATUS_BOX, STATUS_COLOR, statusLabel } from "@/components/v2/status-icon";
import { HandBox, HandStar, PEN_RED } from "@/components/v2/hand";
import { FileRows, type FileRowItem } from "@/components/v2/file-rows";
import { SubmissionHistory } from "@/components/v2/submission-history";

/** 과제 머리: 메인 체크리스트와 같은 손그림 체크박스 + 제목 + 상태 한 줄. */
function TaskHead({ a, kindNote }: { a: Assignment; kindNote?: string }) {
  const late = a.status === "late" || a.status === "resubmit";
  const due = a.status === "review" || a.status === "done" ? null : `${dueText(a.due_at)}까지`;
  const memo = a.teacher_memo && (a.status === "resubmit" || a.status === "done") ? a.teacher_memo : null;
  return (
    <div className="flex items-start gap-3">
      <HandBox state={STATUS_BOX[a.status]} size={26} className="mt-[1px] flex-none" />
      <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
        <h3 className="m-0 flex items-start gap-1 text-[17px] font-semibold leading-[1.4]">
          <span className="min-w-0">{a.title}</span>
          {a.priority === "high" ? (
            <span className="flex-none" role="img" aria-label="중요">
              <HandStar size={20} rotate={-8} />
            </span>
          ) : null}
        </h3>
        <p className="m-0 text-[14px] leading-[1.45]" style={{ color: STATUS_COLOR[a.status] }}>
          <span className={late ? "font-semibold" : ""}>{statusLabel(a.status, a.late_days)}</span>
          {due ? <span className="text-[#4A4A4A]"> · {due}</span> : null}
        </p>
        {[kindNote, a.textbook_label, a.description, a.source_label ? `출처: ${a.source_label}` : null].filter(Boolean).length ? (
          <p className="m-0 text-[15px] leading-[1.5] text-[#4A4A4A]">
            {[kindNote, a.textbook_label, a.description, a.source_label ? `출처: ${a.source_label}` : null].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {memo ? (
          <p className="m-0 text-[15px] leading-[1.55]" style={{ color: a.status === "resubmit" ? PEN_RED : "#000" }}>
            림쌤: {memo}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function materialRows(a: Assignment, studentId: number): FileRowItem[] {
  return (a.materials ?? []).map((m) => ({
    key: `m${m.id}`,
    name: m.file_name,
    label: "받은 자료",
    size: m.size,
    contentType: m.content_type,
    openUrl: materials.studentUrl(studentId, m.id),
    downloadUrl: materials.studentUrl(studentId, m.id, true),
  }));
}

export function fileInputId(assignmentId: number) {
  return `v2-file-${assignmentId}`;
}

export function SubmitBlock({
  a,
  studentId,
  onChange,
}: {
  a: Assignment;
  studentId: number;
  onChange: (next: Assignment) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 올리지 못한 파일은 그대로 들고 있다가 '다시 올리기'로 다시 보내요 (다시 고르지 않아도 돼요).
  const [failed, setFailed] = useState<File[]>([]);
  const [sending, setSending] = useState<File[]>([]);
  const [adding, setAdding] = useState(false);
  const hasFiles = a.submissions.length > 0;
  // 처음 내기(아직 안 냄·마감 지남) 또는 다시 내기 요청 · 확인 대기 중 '추가 제출하기'
  const canAdd = a.status === "review" || a.status === "resubmit";
  const open = !hasFiles ? a.status === "pending" || a.status === "late" || a.status === "resubmit" : adding;

  const send = async (files: File[]) => {
    if (!files.length) return;
    setError("");
    setBusy(true);
    setSending(files);
    try {
      onChange(await v2.submit(a.id, studentId, files));
      setFailed([]);
      setAdding(false);
    } catch (err) {
      setFailed(files);
      setError(err instanceof Error ? err.message : "올리지 못했어요.");
    } finally {
      setBusy(false);
      setSending([]);
    }
  };

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    await send(files);
  };

  const cancel = async (submissionId: number) => {
    setError("");
    setBusy(true);
    try {
      onChange(await v2.cancelSubmission(submissionId, studentId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "취소하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  if (a.kind === "mock") return <MockBlock a={a} studentId={studentId} />;

  const pickButton = "flex h-[84px] flex-col items-center justify-center gap-2 rounded-[14px] border border-[#DADADA] bg-white text-[15px] font-semibold disabled:opacity-50";

  return (
    <div id={`a-${a.id}`} className="flex scroll-mt-6 flex-col gap-4">
      <TaskHead a={a} />
      {a.materials?.length ? (
        <div className="pl-[38px]">
          <FileRows items={materialRows(a, studentId)} ariaLabel="받은 자료" />
        </div>
      ) : null}

      {hasFiles ? (
        <div className="flex flex-col gap-[10px] pl-[38px]">
          <SubmissionHistory
            label="낸 파일"
            submissions={a.submissions}
            openUrl={(s) => v2.fileUrl(s.id)}
            downloadUrl={(s) => v2.fileUrl(s.id, true)}
            fileExtra={(s) =>
              s.can_cancel ? (
                <button type="button" onClick={() => cancel(s.id)} disabled={busy} className="h-11 flex-none px-2 text-[14px] font-semibold text-[#4A4A4A]">
                  취소
                </button>
              ) : null
            }
          />
          {canAdd && !open ? (
            <button
              type="button"
              onClick={() => setAdding(true)}
              disabled={busy}
              className={`flex h-12 items-center justify-center gap-2 rounded-[12px] text-[15px] font-semibold disabled:opacity-50 ${a.status === "resubmit" ? "bg-black text-white" : "border border-[#CFCFCF] bg-white"}`}
            >
              {a.status === "resubmit" ? "고쳐서 다시 내기" : "추가 제출하기"}
            </button>
          ) : null}
          {canAdd && !open ? <p className="m-0 text-[13px] leading-[1.5] text-[#5C5C5C]">먼저 낸 파일은 지워지지 않고 그대로 남아요.</p> : null}
        </div>
      ) : null}

      {open ? (
        <div className="flex flex-col gap-[10px] pl-[38px]">
          {hasFiles ? (
            <div className="flex items-center justify-between">
              <span className="text-[15px] font-semibold">{a.status === "resubmit" ? "고쳐서 다시 내기" : "추가 제출하기"}</span>
              <button type="button" onClick={() => setAdding(false)} disabled={busy} className="h-10 px-2 text-[14px] text-[#4A4A4A]">
                닫기
              </button>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <label className={pickButton} aria-disabled={busy}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 8h3l2-2.5h6L17 8h3v11H4z" />
                <circle cx="12" cy="13" r="3.5" />
              </svg>
              사진 찍기
              <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={upload} disabled={busy} />
            </label>
            <label className={pickButton} aria-disabled={busy}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 3h8l4 4v14H6z" />
                <path d="M14 3v4h4M9 13h6M9 17h4" />
              </svg>
              PDF나 사진 고르기
              <input
                id={fileInputId(a.id)}
                type="file"
                accept="application/pdf,image/*"
                multiple
                className="sr-only"
                onChange={upload}
                disabled={busy}
              />
            </label>
          </div>
          {busy && sending.length ? (
            <p className="m-0 text-[14px] leading-[1.5] text-[#5C5C5C]" role="status">
              {sending.length}개 올리는 중이에요…
            </p>
          ) : null}
        </div>
      ) : null}
      {failed.length && !busy ? (
        <div className="flex flex-col gap-2 pl-[38px]" role="alert">
          <p className="m-0 text-[14px] text-[#B33F00]">
            {failed.length}개를 올리지 못했어요. {failed.map((f) => f.name).join(", ")}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void send(failed)} className="h-11 flex-1 rounded-[10px] bg-black text-[15px] font-semibold text-white">
              다시 올리기
            </button>
            <button type="button" onClick={() => setFailed([])} className="h-11 rounded-[10px] border border-[#CFCFCF] px-3 text-[14px]">
              그만두기
            </button>
          </div>
        </div>
      ) : null}
      {error ? <p className="m-0 text-[15px] text-[#B33F00]">{error}</p> : null}
    </div>
  );
}

/**
 * 모의고사 과제: 시험지는 여기서 바로 열고 받을 수 있어요 (종이에 풀 때 답안 입력 화면에 갈 필요 없음).
 * 답안·오답노트는 모의고사 화면에서. 해설지는 서버가 결과를 낸 뒤에만 내려 줘요 (기존 공개 조건 그대로).
 */
function MockBlock({ a, studentId }: { a: Assignment; studentId: number }) {
  const cta =
    a.status === "resubmit" ? "고쳐서 다시 내기" : a.status === "review" ? "낸 답안 보기" : a.status === "done" ? "결과 보기" : "답안 입력하기";
  const papers: FileRowItem[] = (a.mock_files ?? []).map((f) => ({
    key: `p${f.id}`,
    name: f.file_name,
    label: f.purpose === "paper" ? "시험지" : "해설지",
    size: f.size,
    contentType: f.content_type,
    openUrl: mock.fileUrl(studentId, f.id),
    downloadUrl: mock.fileUrl(studentId, f.id, true),
  }));
  const hasPaper = papers.some((p) => p.label === "시험지");
  const files = [...papers, ...materialRows(a, studentId)];
  return (
    <div id={`a-${a.id}`} className="flex scroll-mt-6 flex-col gap-4">
      <TaskHead a={a} kindNote={a.mock_exam_title && a.mock_exam_title !== a.title ? `모의고사 · ${a.mock_exam_title}` : "모의고사"} />
      <div className="flex flex-col gap-3 pl-[38px]">
        {a.mock_ready === false ? (
          <p className="m-0 text-[14px] leading-[1.5] text-[#5C5C5C]">시험지 연결 전이에요. 선생님이 연결하면 여기서 받고 응시할 수 있어요.</p>
        ) : !hasPaper ? (
          <p className="m-0 text-[14px] leading-[1.5] text-[#5C5C5C]">시험지 파일은 아직 없어요. 종이 시험지로 풀고 답안만 입력해도 돼요.</p>
        ) : null}
        <FileRows items={files} ariaLabel="시험지와 자료" />
        {a.mock_ready === false ? null : (
          <Link
            href={`/v2/mock/${a.id}`}
            className={`flex h-12 items-center justify-center rounded-xl text-[15px] font-semibold ${
              a.status === "review" || a.status === "done" ? "border border-[#CFCFCF] bg-white" : "bg-black text-white"
            }`}
          >
            {cta}
          </Link>
        )}
      </div>
    </div>
  );
}
