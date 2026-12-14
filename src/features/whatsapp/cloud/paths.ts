// WA-02 / WA-03: the settings page, and the webhook Meta posts to (an exact public path of the proxy).
export const whatsappSettingsPath = (orgId: string) => `/o/${orgId}/settings/whatsapp-cloud`;
export const whatsappWebhookPath = "/api/whatsapp/webhook";
