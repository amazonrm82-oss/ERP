import "server-only";

import { unstable_cache } from "next/cache";

import { anonHealthCall, healthOk } from "@/features/health/health-server";
import { createStatusReader, STATUS_OK_SECONDS, type SystemStatus } from "@/features/health/status";

/**
 * WEB-06: the status page's check is OPS-05's own (public.health_check() with a plain anon client, 3 s). A good answer is
 * kept a minute for everyone; a failure throws inside the cache, so it is never stored there, and is held 15 seconds in this
 * server instance by createStatusReader. No service key, no new function, nothing per visitor.
 */
const readCached = unstable_cache(
  async (): Promise<SystemStatus> => {
    if (!(await healthOk(anonHealthCall()))) throw new Error("health check failed");
    return { ok: true, checkedAt: new Date().toISOString() };
  },
  ["system-status"],
  { revalidate: STATUS_OK_SECONDS },
);

export const readSystemStatus = createStatusReader(readCached);
