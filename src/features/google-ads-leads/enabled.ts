import "server-only";

type Env = Record<string, string | undefined>;

/**
 * CAP-13 review M1 (owner (818) א: "a fake provider until I set keys in Vercel"): the Google Ads lead webhook works only
 * once the owner sets GOOGLE_ADS_LEADS_ENABLED=on in Vercel. Until then the route answers 503 without reading the database,
 * the connect action answers "עדיין לא זמין" and the settings card shows "בקרוב". This file is the ONLY reader of the name
 * (eslint refuses it elsewhere).
 */
export function googleLeadsEnabled(env: Env = process.env): boolean {
  return (env.GOOGLE_ADS_LEADS_ENABLED?.trim() ?? "") === "on";
}
