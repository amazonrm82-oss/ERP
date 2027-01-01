// CMP-06: the landing pages' pages. The public ones sit under the proxy's public prefixes (/f/, /api/forms/), on our own
// domain (owner (1139) ב: no custom domain per business).
export const landingPagesSettingsPath = (orgId: string) => `/o/${orgId}/settings/landing-pages`;
export const landingPageEditPath = (orgId: string, pageId: string) => `/o/${orgId}/settings/landing-pages/${pageId}`;
export const publicLandingPagePath = (token: string) => `/f/lp/${token}`;
export const landingPageSubmitPath = (token: string) => `/api/forms/lp/${token}`;
