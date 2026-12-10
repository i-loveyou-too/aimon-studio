export type Block = { id: string; type: string; props: Record<string, any> };
export type Section = { id: string; layout: "one" | "two" | "grid"; blocks: Block[] };
export type Page = { id: string; title: string; path: string; audience: "teacher" | "student" | "parent" | "public"; sections: Section[] };
export type Flow = { id: string; name: string; enabled: boolean; trigger: any; steps: any[] };
export type Spec = {
  version: 1;
  meta: { title: string; description: string };
  theme: { accent: string; paper: "plain" | "grid" | "lined"; font: "sans" | "serif" | "hand" };
  modules: Record<string, { settings: Record<string, any> }>;
  pages: Page[];
  flows: Flow[];
};
export type Me = { id: string; email: string; name: string; workspaces: { id: string; slug: string; name: string; kind: string; role: string }[] };
export type BlockManifest = { name: string; title: string; audiences: string[]; data_tool: string | null; props_schema: any };
export type ToolManifest = { name: string; title: string; description: string; risk: string; roles: string[]; flow: boolean; input_schema: any };
export type ModuleManifest = {
  id: string; version: string; title: string; description: string; core: boolean; depends_on: string[];
  settings_schema: any; tools: ToolManifest[]; blocks: BlockManifest[]; events: string[];
};
export type Project = { id: string; slug: string; name: string; current_rev: number; published_rev: number | null; archived: boolean };
