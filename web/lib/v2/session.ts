"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getAdmin, getStudent } from "@/lib/storage";
import type { StoredAdmin, StoredStudent } from "@/lib/types";

/** Shares the 1.0 login. Sends the visitor to the 2.0 login page when nobody is signed in. */
export function useStudentSession(): StoredStudent | null {
  const router = useRouter();
  const [student, setStudent] = useState<StoredStudent | null>(null);
  useEffect(() => {
    const s = getStudent();
    if (!s) router.replace("/v2/login");
    else setStudent(s);
  }, [router]);
  return student;
}

export function useAdminSession(): StoredAdmin | null {
  const router = useRouter();
  const [admin, setAdmin] = useState<StoredAdmin | null>(null);
  useEffect(() => {
    const a = getAdmin();
    if (!a?.isLoggedIn) router.replace("/v2/teacher/login");
    else setAdmin(a);
  }, [router]);
  return admin;
}
