"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { saveStudent } from "@/lib/storage";
import type { StudentLoginResponse } from "@/lib/types";
import { AimonLogo } from "@/components/v2/logo";

export default function V2LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const student = await apiFetch<StudentLoginResponse>("/auth/student-login", {
        method: "POST",
        body: { phone: phone.replace(/\D/g, "") },
      });
      saveStudent(student);
      router.replace("/v2");
    } catch {
      setError("등록된 번호가 아니에요. 번호를 다시 확인해 주세요.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-[420px] flex-col px-5 pb-10 pt-6">
      <AimonLogo />
      <form onSubmit={onSubmit} className="mt-16 flex flex-col gap-6">
        <h1 className="text-[26px] font-bold leading-[1.4] tracking-[-0.035em]">
          휴대폰 번호로
          <br />
          시작해요
        </h1>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">휴대폰 번호</span>
          <input
            type="tel"
            inputMode="numeric"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="01012345678"
            className="h-14 rounded-[14px] border border-[#D9D9D9] px-4 text-[17px] outline-none focus:border-black"
          />
        </label>
        {error ? <p className="text-[15px] text-[#B33F00]">{error}</p> : null}
        <button
          type="submit"
          disabled={loading || phone.replace(/\D/g, "").length < 10}
          className="h-[54px] rounded-[14px] bg-black text-[17px] font-semibold text-white disabled:bg-[#D9D9D9] disabled:text-[#6E6E6E]"
        >
          {loading ? "확인하는 중" : "시작하기"}
        </button>
      </form>
      <Link href="/v2/teacher/login" className="mt-auto flex min-h-[44px] items-center justify-center text-[14px] text-[#4A4A4A] underline underline-offset-4">
        선생님으로 들어가기
      </Link>
    </main>
  );
}
