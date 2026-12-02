// PRM-03: the custom roles pages. Kept here rather than in src/lib/paths.ts (shared); the lead may move them there.
export const customRolesPath = (orgId: string) => `/o/${orgId}/settings/roles`;
export const customRolePath = (orgId: string, roleId: string) => `/o/${orgId}/settings/roles/${roleId}`;
export const memberCustomRolePath = (orgId: string, userId: string) => `/o/${orgId}/settings/users/${userId}/role`;
