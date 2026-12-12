// Every edit in the Studio becomes an RFC 6902 JSON Patch against the spec (same as the agent and flows).
import type { Block, Spec } from "./studio-types";

export type Op = { op: string; path: string; value?: unknown; from?: string };

const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
export const blockPath = (p: number, s: number, b?: number | "-") =>
  `/pages/${p}/sections/${s}/blocks${b === undefined ? "" : `/${b}`}`;

export function uid(prefix: string, taken: Set<string>) {
  for (let i = 1; ; i++) {
    const id = `${prefix}${i}`;
    if (!taken.has(id)) return id;
  }
}

export function allIds(spec: Spec) {
  const ids = new Set<string>();
  spec.pages.forEach((p) => p.sections.forEach((s) => { ids.add(s.id); s.blocks.forEach((b) => ids.add(b.id)); }));
  return ids;
}

/** Ops to add a block; declares its module in spec.modules first if needed. */
export function addBlock(spec: Spec, p: number, s: number, index: number, type: string): Op[] {
  const mod = type.split(".")[0];
  const ops: Op[] = [];
  if (mod !== "core" && !spec.modules[mod]) ops.push({ op: "add", path: `/modules/${esc(mod)}`, value: { settings: {} } });
  const id = uid(type.split(".")[1].replace(/_/g, "-").slice(0, 12) + "-", allIds(spec));
  const block: Block = { id, type, props: {} };
  ops.push({ op: "add", path: blockPath(p, s, index), value: block });
  return ops;
}

/** Move a block between/within sections. JSON Patch move semantics: remove first, then insert. */
export function moveBlock(from: [number, number, number], to: [number, number, number]): Op[] {
  const [fp, fs, fb] = from;
  let [tp, ts, tb] = to;
  if (fp === tp && fs === ts && tb > fb) tb -= 1;
  if (fp === tp && fs === ts && tb === fb) return [];
  return [{ op: "move", from: blockPath(fp, fs, fb), path: blockPath(tp, ts, tb) }];
}

export const removeBlock = (p: number, s: number, b: number): Op[] => [{ op: "remove", path: blockPath(p, s, b) }];
export const setProps = (p: number, s: number, b: number, props: Record<string, unknown>): Op[] =>
  [{ op: "replace", path: `${blockPath(p, s, b)}/props`, value: props }];

export function addSection(spec: Spec, p: number, layout: "one" | "two" | "grid" = "one"): Op[] {
  return [{ op: "add", path: `/pages/${p}/sections/-`, value: { id: uid("sec-", allIds(spec)), layout, blocks: [] } }];
}

export function addPage(spec: Spec, title: string, audience: string): Op[] {
  const ids = new Set(spec.pages.map((p) => p.id));
  const id = uid("page-", ids);
  const paths = new Set(spec.pages.map((p) => p.path));
  let path = `/${audience}`;
  for (let i = 2; paths.has(path); i++) path = `/${audience}-${i}`;
  return [{ op: "add", path: "/pages/-", value: { id, title, path, audience, sections: [{ id: uid("sec-", allIds(spec)), layout: "one", blocks: [] }] } }];
}
