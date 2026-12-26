// CNS-11: the consents and unsubscribes report, inside the privacy center
export const consentReportPath = (orgId: string, days?: number) => `/o/${orgId}/settings/privacy/consents${days ? `?days=${days}` : ""}`;
