// PRJ-01..PRJ-04: the pages of projects and hours. Kept here rather than in src/lib/paths.ts (shared); the lead may move
// them there when merging.
export const projectsPath = (orgId: string, view?: "board" | "list") => `/o/${orgId}/projects${view === "list" ? "?view=list" : ""}`;
export const projectPath = (orgId: string, projectId: string) => `/o/${orgId}/projects/${projectId}`;
export const newProjectPath = (orgId: string, dealId?: string) => `/o/${orgId}/projects/new${dealId ? `?deal=${dealId}` : ""}`;
export const projectSettingsPath = (orgId: string) => `/o/${orgId}/settings/projects`;
export const timePath = (orgId: string) => `/o/${orgId}/time`;
