"use client";
// Opens the existing AIMON screens (/v2) for one channel. Signed in to STUDIO: straight in, with the
// localStorage the 2.x screens read (mathcheck-student / mathcheck-admin). Not signed in: remember the channel and
// go to the 2.x login (student phone / teacher).
import { use, useEffect, useState } from "react";
import { post } from "@/lib/studio-api";

type Enter = { next: string; student: { id: number; name: string; grade: string } | null;
  admin: { id: number; username: string; isLoggedIn: boolean } | null };

export default function OpenAimon({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ as?: string }> }) {
  const { ws } = use(params);
  const { as } = use(searchParams);
  const [err, setErr] = useState("");
  useEffect(() => {
    (async () => {
      try {
        const r = await post<Enter>("/aimon/enter", { ws });
        if (r.student) localStorage.setItem("mathcheck-student", JSON.stringify(r.student));
        if (r.admin) localStorage.setItem("mathcheck-admin", JSON.stringify(r.admin));
        location.replace(r.next);
      } catch (e: any) {
        if (e?.status === 401) {
          try {
            await post(`/aimon/channel/${ws}`);
            location.replace(as === "teacher" ? "/v2/teacher/login" : "/v2/login");
          } catch (e2: any) { setErr(e2?.message || "학원 주소를 찾을 수 없어요."); }
        } else setErr(e?.message || "열 수 없어요.");
      }
    })();
  }, [ws, as]);
  return <main className="page" style={{ padding: 40 }}>{err ? <p>{err}</p> : <p className="muted">AIMON 화면을 여는 중…</p>}</main>;
}
