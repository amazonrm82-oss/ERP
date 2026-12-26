// CMS-01 .. CMS-04: the commission pages. Kept here rather than in src/lib/paths.ts (shared); the lead may move them there
// when merging.
export const commissionsPath = (orgId: string) => `/o/${orgId}/commissions`;
export const commissionStatementPath = (orgId: string, userId: string, month: string) =>
  `/o/${orgId}/commissions/${userId}?month=${month.slice(0, 7)}`;
export const commissionExportPath = (orgId: string, userId: string, month: string, format: "csv" | "xlsx") =>
  `/o/${orgId}/commissions/${userId}/export?month=${month.slice(0, 7)}&format=${format}`;
export const commissionSettingsPath = (orgId: string) => `/o/${orgId}/settings/commissions`;
