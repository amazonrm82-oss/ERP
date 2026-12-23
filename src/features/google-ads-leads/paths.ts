// CAP-13: the address Google Ads posts a business's leads to (an exact public pattern of the proxy).
export const googleLeadsWebhookPath = (hook: string) => `/api/google-ads/leads/${hook}`;
