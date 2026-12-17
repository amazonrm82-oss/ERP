// CAP-14 / EML-03: the settings page of the business's intake address (the personal BCC address is on the account page),
// and the webhook (an exact public pattern of the proxy).
export const inboundEmailSettingsPath = (orgId: string) => `/o/${orgId}/settings/inbound-email`;
export const inboundEmailWebhookPath = (provider: string) => `/api/email/inbound/${provider}`;
