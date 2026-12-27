// PRJ-01..PRJ-04: the pages of projects and hours. Kept here rather than in src/lib/paths.ts (shared); the lead may move
// them there when merging.
export const projectsPath = (orgId: string, view?: "board" | "list", board?: string | null) => {
  const query = new URLSearchParams();
  if (view === "list") query.set("view", "list");
  // owner (933) ב: a template's own board (the business-wide board has no parameter)
  if (board) query.set("board", board);
  const text = query.toString();
  return `/o/${orgId}/projects${text ? `?${text}` : ""}`;
};
export const projectPath = (orgId: string, projectId: string) => `/o/${orgId}/projects/${projectId}`;
export const newProjectPath = (orgId: string, dealId?: string) => `/o/${orgId}/projects/new${dealId ? `?deal=${dealId}` : ""}`;
export const projectSettingsPath = (orgId: string) => `/o/${orgId}/settings/projects`;
export const timePath = (orgId: string) => `/o/${orgId}/time`;
