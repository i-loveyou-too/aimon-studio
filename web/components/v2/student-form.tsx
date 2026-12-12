"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { roster, STUDENT_GRADES, type ApiError, type StudentDetail, type StudentInput } from "@/lib/v2/api";

type Dup = { id: number; name: string } | null;

const digits = (v: string) => v.replace(/\D/g, "");

/** Shows 010-1234-5678 while typing; the server stores digits only. */
function formatPhone(v: string): string {
  const d = digits(v).slice(0, 11);
  if (d.startsWith("02")) {
    if (d.length <= 2) return d;
    if (d.length <= 5) return `${d.slice(0, 2)}-${d.slice(2)}`;
    if (d.length <= 9) return `${d.slice(0, 2)}-${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
    return `${d.slice(0, 2)}-${d.slice(2, 6)}-${d.slice(6, 10)}`;
  }
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(-4)}`;
}

/**
 * Add or edit one student. Name and phone are required; the phone doubles as the login id,
 * so it is checked for duplicates while typing and again on save.
 */
export function StudentForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial?: StudentDetail | null;
  onSaved: (s: StudentDetail) => void;
  onCancel: () => void;
}) {
  const editing = !!initial;
  const [name, setName] = useState(initial?.name ?? "");
  const [phone, setPhone] = useState(initial ? formatPhone(initial.phone) : "");
  const [school, setSchool] = useState(initial?.school ?? "");
  const [grade, setGrade] = useState(initial && initial.grade !== "미정" ? initial.grade : "");
  const [parentPhone, setParentPhone] = useState(initial?.parent_phone ? formatPhone(initial.parent_phone) : "");
  const [startedOn, setStartedOn] = useState(initial?.started_on ?? "");
  const [memo, setMemo] = useState(initial?.memo ?? "");
  const [dup, setDup] = useState<Dup>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const phoneDigits = digits(phone);
  const phoneChanged = !initial || phoneDigits !== digits(initial.phone);
  const legacyGrade = initial && !STUDENT_GRADES.includes(initial.grade as (typeof STUDENT_GRADES)[number]) && initial.grade !== "미정" ? initial.grade : null;

  useEffect(() => {
    if (!phoneChanged || phoneDigits.length < 10) return;
    let live = true;
    const t = setTimeout(() => {
      roster
        .phoneCheck(phoneDigits, initial?.id)
        .then((r) => {
          if (live) setDup(r.existing_id ? { id: r.existing_id, name: r.existing_name ?? "" } : null);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [phoneDigits, phoneChanged, initial?.id]);

  const shownDup = phoneChanged && phoneDigits.length >= 10 ? dup : null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!name.trim()) return setError("이름을 넣어 주세요.");
    if (!/^0\d{8,10}$/.test(phoneDigits)) return setError("전화번호를 숫자 10~11자리로 넣어 주세요.");
    if (parentPhone && !/^0\d{8,10}$/.test(digits(parentPhone))) return setError("학부모 전화번호를 다시 확인해 주세요.");
    if (shownDup) return setError(`이미 ${shownDup.name} 학생이 쓰는 번호예요.`);
    if (editing && phoneChanged && !window.confirm("전화번호를 바꾸면 학생은 다음 로그인부터 새 번호로 들어와요. 바꿀까요?")) return;
    const body: StudentInput = {
      name: name.trim(),
      phone: phoneDigits,
      school: school.trim() || null,
      grade: grade || (legacyGrade ?? null),
      parent_phone: digits(parentPhone) || null,
      started_on: startedOn || null,
      memo: memo.trim() || null,
    };
    setBusy(true);
    try {
      const saved = initial ? await roster.update(initial.id, body) : await roster.create(body);
      onSaved(saved);
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.status === 409 && e2.data && typeof e2.data.student_id === "number") {
        setDup({ id: e2.data.student_id, name: String(e2.data.name ?? "") });
      }
      setError(e2.message || "저장하지 못했어요.");
    } finally {
      setBusy(false);
    }
  };

  const field = "h-11 w-full rounded-[10px] border border-[#DADADA] bg-white px-3 text-[15px] outline-none focus:border-black";
  const label = "text-[14px] font-semibold";

  return (
    <form onSubmit={save} aria-label={editing ? "학생 정보 고치기" : "새 학생 등록"} className="flex flex-col gap-4 rounded-2xl border border-[#E0E0E0] bg-white p-5">
      <h2 className="m-0 text-[18px] font-bold">{editing ? "학생 정보 고치기" : "새 학생 등록"}</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className={label}>
            이름 <span className="text-[#B33F00]">*</span>
          </span>
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" required />
        </label>
        <label className="flex flex-col gap-2">
          <span className={label}>
            학생 전화번호 <span className="text-[#B33F00]">*</span>
          </span>
          <input
            className={field}
            value={phone}
            onChange={(e) => setPhone(formatPhone(e.target.value))}
            inputMode="tel"
            placeholder="010-0000-0000"
            autoComplete="off"
            required
            aria-describedby="phone-help"
          />
          <span id="phone-help" className="text-[13px] text-[#5C5C5C]">
            {shownDup ? (
              <span className="text-[#B33F00]">
                이미 등록된 번호예요.{" "}
                <Link href={`/v2/teacher/students/${shownDup.id}`} className="font-semibold underline underline-offset-4">
                  {shownDup.name || "기존 학생"} 보기
                </Link>
              </span>
            ) : (
              "이 번호가 학생 로그인 아이디가 돼요."
            )}
          </span>
        </label>
        <label className="flex flex-col gap-2">
          <span className={label}>학교</span>
          <input className={field} value={school} onChange={(e) => setSchool(e.target.value)} autoComplete="off" />
        </label>
        <label className="flex flex-col gap-2">
          <span className={label}>학년</span>
          <select className={field} value={grade} onChange={(e) => setGrade(e.target.value)}>
            <option value="">{legacyGrade ? `${legacyGrade} (그대로)` : "고르지 않음"}</option>
            {STUDENT_GRADES.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-2">
          <span className={label}>학부모 전화번호</span>
          <input className={field} value={parentPhone} onChange={(e) => setParentPhone(formatPhone(e.target.value))} inputMode="tel" placeholder="010-0000-0000" autoComplete="off" />
        </label>
        <label className="flex flex-col gap-2">
          <span className={label}>수업 시작일</span>
          <input type="date" className={field} value={startedOn} onChange={(e) => setStartedOn(e.target.value)} />
        </label>
      </div>
      <label className="flex flex-col gap-2">
        <span className={label}>선생님 메모</span>
        <textarea
          className="min-h-[88px] w-full rounded-[10px] border border-[#DADADA] bg-white px-3 py-2 text-[15px] outline-none focus:border-black"
          value={memo}
          onChange={(e) => setMemo(e.target.value)}
          placeholder="학생에게는 보이지 않아요."
        />
      </label>
      <p className="m-0 min-h-[20px] text-[14px] text-[#B33F00]" aria-live="polite">
        {error}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-11 rounded-[10px] border border-[#DADADA] bg-white px-4 text-[15px]">
          취소
        </button>
        <button type="submit" disabled={busy} className="h-11 rounded-[10px] bg-black px-5 text-[15px] font-semibold text-white disabled:opacity-50">
          {busy ? "저장하는 중…" : editing ? "고친 내용 저장" : "학생 등록"}
        </button>
      </div>
    </form>
  );
}
