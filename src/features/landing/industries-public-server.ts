import "server-only";

import { unstable_cache } from "next/cache";

import type { IndustryKit } from "@/features/industry-templates/kits";
import { PUBLIC_READ_BACKOFF_MS, withBackoff } from "@/features/platform/subprocessors";
import { errorCode } from "@/lib/db-read";
import { logEvent } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { INDUSTRY_KITS_CACHE_TAG, kitsReadFailureLine, publicKitsOrThrow } from "./industry-kits-public";

/**
 * ADM-06 (owner (618) ב, (620) א, 2 December 2026): the industry pages read the PUBLISHED, not hidden kits with the service
 * key, through public.industry_kits_public() only (service_role only, no arguments, the public fields the pages show).
 * No input from the visitor reaches it. Rate limits: the result is cached for an hour (and dropped when the platform owner
 * publishes or hides an industry template); the database function itself answers at most 60 reads a minute in total; and
 * a failed read (error, refusal, missing key) is not cached and holds further reads for a minute in this server instance.
 */
const readCached = unstable_cache(
  async (): Promise<Record<string, IndustryKit>> => {
    const service = createServiceClient();
    if (!service) throw new Error("industry kits: service key not configured");
    const { data, error } = await service.rpc("industry_kits_public");
    if (error) throw new Error(`industry_kits_public failed: ${errorCode(error)}`);
    // inside the cached read: at most one line per dropped entry per cache fill, the key only
    return publicKitsOrThrow(data, (key) => logEvent("warn", "industry_kits.entry_dropped", { details: `industry kit entry left out: ${key}` }));
  },
  ["industry-kits-public"],
  { revalidate: 3600, tags: [INDUSTRY_KITS_CACHE_TAG] },
);

/** The published kits by key, or null when they cannot be read (the pages then show the code's kits). */
// a failure is logged once per back-off window, never with a secret or a body
export const readPublicIndustryKits = withBackoff(readCached, PUBLIC_READ_BACKOFF_MS, Date.now, (error) => {
  logEvent("error", "industry_kits.read_failed", { details: kitsReadFailureLine(error) });
});
