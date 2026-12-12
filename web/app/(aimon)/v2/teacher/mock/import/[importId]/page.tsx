"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { roster, type StudentPick } from "@/lib/v2/api";
import { useAdminSession } from "@/lib/v2/session";
import { TeacherSidebar } from "@/components/v2/teacher-sidebar";
import { ImportEditor } from "@/components/v2/mock-import/import-editor";

/** 공용 시험지 가져오기 검토 (학생 전용 시험지는 학생 화면의 모의고사 탭에서 같은 편집기를 써요). */
export default function V2MockImportPage() {
  const admin = useAdminSession();
  const router = useRouter();
  const params = useParams<{ importId: string }>();
  const [students, setStudents] = useState<StudentPick[]>([]);

  useEffect(() => {
    if (admin) roster.picks().then(setStudents).catch(() => undefined);
  }, [admin]);

  if (!admin) return null;
  return (
    <div className="flex min-h-screen flex-wrap content-start md:content-stretch">
      <TeacherSidebar active="mock" students={students} studentFilter={null} />
      <main className="min-w-0 flex-[999_1_560px] px-4 pb-12 pt-5 md:px-8 md:pt-[26px]">
        <ImportEditor
          importId={Number(params.importId)}
          students={students}
          onBack={() => router.push("/v2/teacher/mock/exams")}
          onFinished={(r) => router.push(`/v2/teacher/mock/exams/${r.exam.id}`)}
        />
      </main>
    </div>
  );
}
