"use client";
import { useState } from "react";
import { post } from "@/lib/studio-api";

export default function Login() {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [f, setF] = useState({ email: "", password: "", name: "" });
  const [err, setErr] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    try {
      await post(`/auth/${mode}`, mode === "login" ? { email: f.email, password: f.password } : f);
      location.href = "/";
    } catch (x: any) { setErr(x.message); }
  };
  return (
    <div className="wrap" style={{ maxWidth: 400, paddingTop: 80 }}>
      <h1 className="brand" style={{ fontSize: "1.6rem" }}>AIMON <b className="pen">STUDIO</b></h1>
      <p className="muted" style={{ margin: "6px 0 24px" }}>나만의 교육 시스템을 만들고 운영해요.</p>
      <form className="col sheet" onSubmit={submit}>
        {mode === "signup" && <label className="lbl">이름<input className="field" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></label>}
        <label className="lbl">이메일<input className="field" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></label>
        <label className="lbl">비밀번호<input className="field" type="password" minLength={mode === "signup" ? 8 : 1} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></label>
        {err && <p className="err">{err}</p>}
        <button className="btn primary">{mode === "login" ? "로그인" : "가입하기"}</button>
        <button type="button" className="btn ghost small" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
          {mode === "login" ? "처음이에요 → 가입" : "이미 계정이 있어요 → 로그인"}
        </button>
      </form>
    </div>
  );
}
