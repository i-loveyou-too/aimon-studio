"use client";
import { useEffect } from "react";

export type ToastMsg = { text: string; undo?: () => void } | null;

export default function Toast({ msg, clear }: { msg: ToastMsg; clear: () => void }) {
  useEffect(() => { if (msg) { const t = setTimeout(clear, 6000); return () => clearTimeout(t); } }, [msg]);
  if (!msg) return null;
  return (
    <div className="toast" role="status">
      <span>{msg.text}</span>
      {msg.undo ? <button onClick={() => { msg.undo!(); clear(); }}>되돌리기</button> : null}
    </div>
  );
}
