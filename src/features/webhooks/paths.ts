// API-04: the outgoing webhooks page. Kept here rather than in src/lib/paths.ts (shared); the lead may move it there.
export const webhooksPath = (orgId: string) => `/o/${orgId}/settings/webhooks`;
