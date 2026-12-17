import { createFakeAdsProvider } from "./fake";
import type { AdsProvider } from "./types";

type Env = Record<string, string | undefined>;

/** ADS-02 .. ADS-05: the ad platform adapters by code. Only "fake" until Meta and Google approve (owner (526) א, (781) א). */
const ADAPTERS: Record<string, () => AdsProvider> = {
  fake: createFakeAdsProvider,
};

/** Adapters that may run only off Vercel or on a Vercel development environment. */
const LOCAL_ONLY = new Set(["fake"]);

/**
 * The provider named by ADS_PROVIDER, or null (none configured, unknown, or the fake on a Vercel production or preview
 * deployment). No provider = no account can be connected and the two job kinds are not registered, so their jobs wait.
 * The database also refuses to hand out an event or a pull while app.settings `ads_fake` is not 'on' (app.ad_provider_usable).
 */
export function adsProvider(env: Env = process.env): AdsProvider | null {
  const name = (env.ADS_PROVIDER?.trim() ?? "").toLowerCase();
  if (name === "" || !Object.hasOwn(ADAPTERS, name)) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return ADAPTERS[name]();
}
