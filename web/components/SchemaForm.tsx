"use client";
// Form generated from a block's props JSON Schema (from the Module Registry). No per-block form code.
import { useEffect, useState } from "react";

type Props = { schema: any; value: Record<string, any>; onSave: (v: Record<string, any>) => void; saving?: boolean; submitLabel?: string; fresh?: boolean };

// Korean labels for common prop keys whose schema title is only the auto-generated English one ("Show", "Hide Done").
const KO_KEY: Record<string, string> = {
  title: "제목", show: "보기", days: "며칠", date: "날짜", hide_done: "끝난 것 숨기기", limit: "개수",
  name: "이름", grade: "학년", school: "학교", status: "상태", phone: "전화", parent_phone: "학부모 전화", tags: "태그", note: "메모",
  id: "대상 ID", changes: "바꿀 내용", version: "버전", reason: "사유", kind: "종류", starts_at: "시작", ends_at: "끝", all_day: "하루 종일",
  student_id: "학생", place: "장소", keep_length: "길이 유지", due: "마감", items: "항목", list_id: "체크리스트", text: "내용", item_id: "항목",
  done: "완료", body: "내용", pinned: "고정", share_with_student: "학생에게 보이기", label: "이름", source: "출처", no: "번호", form: "유형",
  choices: "보기 수", points: "배점", answer: "정답", answer_status: "정답 확인", unit: "단원", area: "과목", difficulty: "난이도",
  file_id: "파일", page: "쪽", solution_file_id: "해설 파일", rights: "권리", item_ids: "문항", layout: "배치", correct: "정답 여부",
  feedback: "피드백", paper_id: "학습지", student_ids: "학생들", ids: "대상들", answers: "답", final: "최종 제출", assignment_id: "과제",
  passed: "통과", until: "까지", max_items: "최대 문항", start: "시작", end: "끝", comment: "총평", expires: "만료",
};
const KO_ENUM: Record<string, string> = {
  "show.active": "재원생만", "show.all": "전체", active: "재원", paused: "휴원", left: "퇴원",
  lesson: "수업", exam: "시험", deadline: "마감", personal: "개인", other: "기타", choice: "객관식", short: "단답형", essay: "서술형", one: "1단", two: "2단",
  internal: "내부용", own: "자체", licensed: "허락받음", verified: "확인됨", unverified: "확인 전",
};
const autoTitle = (k: string) => k.split("_").map((w) => w[0]?.toUpperCase() + w.slice(1)).join(" ");

function resolve(s: any, root: any): any {
  if (s?.$ref) return resolve(root.$defs?.[s.$ref.split("/").pop()], root);
  if (s?.anyOf) return resolve(s.anyOf.find((x: any) => x.type !== "null") || s.anyOf[0], root);
  return s || {};
}

export default function SchemaForm({ schema, value, onSave, saving, submitLabel, fresh }: Props) {
  const [draft, setDraft] = useState<Record<string, any>>(value);
  useEffect(() => setDraft(value), [JSON.stringify(value)]);
  const props = schema?.properties || {};
  const keys = Object.keys(props);
  if (!keys.length) return <p className="muted">설정할 항목이 없어요.</p>;
  const dirty = JSON.stringify(draft) !== JSON.stringify(value);
  return (
    <form className="col" onSubmit={(e) => { e.preventDefault(); onSave(draft); }}>
      {keys.map((k) => {
        const s = resolve(props[k], schema);
        const t = props[k].title && props[k].title !== autoTitle(k) ? props[k].title : KO_KEY[k] || props[k].title || k;
        const label = <>{t}{props[k].description ? <span className="muted small"> · {props[k].description}</span> : null}</>;
        const v = draft[k] ?? s.default ?? "";
        const set = (x: any) => setDraft({ ...draft, [k]: x });
        if (s.enum) return (
          <label key={k} className="lbl">{label}
            <select className="field" name={k} value={v} onChange={(e) => set(e.target.value)}>
              {s.enum.map((o: string) => <option key={o} value={o}>{KO_ENUM[`${k}.${o}`] || KO_ENUM[o] || o}</option>)}
            </select>
          </label>
        );
        if (s.type === "array") return (
          <label key={k} className="lbl">{label}
            <input className="field" name={k} value={Array.isArray(v) ? v.join(", ") : v} placeholder="쉼표로 나눠 적기"
              onChange={(e) => set(e.target.value.split(",").map((x) => x.trim()).filter(Boolean))} />
          </label>
        );
        if (s.type === "boolean") return (
          <label key={k} className="row small"><input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} />{label}</label>
        );
        if (s.type === "integer" || s.type === "number") return (
          <label key={k} className="lbl">{label}
            <input className="field" name={k} type="number" min={s.minimum} max={s.maximum} value={v}
              onChange={(e) => set(e.target.value === "" ? undefined : Number(e.target.value))} />
          </label>
        );
        return (
          <label key={k} className="lbl">{label}
            <input className="field" name={k} type={s.format === "date" ? "date" : "text"} maxLength={s.maxLength} value={v}
              onChange={(e) => set(e.target.value)} />
          </label>
        );
      })}
      <button className="btn primary" disabled={(!dirty && !fresh) || saving}>{saving ? "저장 중…" : submitLabel || "저장"}</button>
    </form>
  );
}
