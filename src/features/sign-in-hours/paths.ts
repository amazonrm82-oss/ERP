// USR-15: the business's sign-in hours (owners and admins)
export const signInHoursSettingsPath = (orgId: string) => `/o/${orgId}/settings/sign-in-hours`;

// the screen a person sees when a business is closed to them by its sign-in hours
export const outsideHoursPath = (orgId: string) => `/app/outside-hours?org=${encodeURIComponent(orgId)}`;
