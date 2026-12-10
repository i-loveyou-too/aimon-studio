"use client";
import { useEffect, useState } from "react";
import { get } from "./api";
import type { Me } from "./types";

export function useMe() {
  const [me, setMe] = useState<Me | null>(null);
  const reload = () => get<Me>("/auth/me").then(setMe).catch(() => { location.href = "/login"; });
  useEffect(() => { reload(); }, []);
  return { me, reload };
}
