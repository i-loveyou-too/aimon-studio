"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { saveAdmin } from "@/lib/storage";
import type { AdminLoginResponse } from "@/lib/types";
import { AimonLogo } from "@/components/v2/logo";

export default function V2TeacherLoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const admin = await apiFetch<AdminLoginResponse>("/auth/admin-login", { method: "POST", body: { username, password } });
      saveAdmin({ ...admin, isLoggedIn: true });
      router.replace("/v2/teacher");
    } catch {
      setError("아이디나 비밀번호가 맞지 않아요.");
    } finally {
      setLoading(false);
    }
  };

  const field = "h-14 rounded-[14px] border border-[#D9D9D9] px-4 text-[17px] outline-none focus:border-black";
  return (
    <main className="mx-auto flex min-h-screen max-w-[420px] flex-col px-5 pb-10 pt-6">
      <AimonLogo />
      <form onSubmit={onSubmit} className="mt-16 flex flex-col gap-5">
        <h1 className="text-[26px] font-bold tracking-[-0.035em]">선생님 로그인</h1>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">아이디</span>
          <input className={field} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </label>
        <label className="flex flex-col gap-2">
          <span className="text-[15px] font-semibold">비밀번호</span>
          <input className={field} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {error ? <p className="text-[15px] text-[#B33F00]">{error}</p> : null}
        <button
          type="submit"
          disabled={loading || !username || !password}
          className="mt-2 h-[54px] rounded-[14px] bg-black text-[17px] font-semibold text-white disabled:bg-[#D9D9D9] disabled:text-[#6E6E6E]"
        >
          {loading ? "확인하는 중" : "들어가기"}
        </button>
      </form>
    </main>
  );
}
