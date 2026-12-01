import "server-only";

import { after } from "next/server";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * TRU-05 (owner (604) ב): counts one sign-in of the person whose session the client holds (public.record_sign_in, a count
 * per person and day, nothing else). Scheduled with after() so it never slows or blocks the sign-in, and it never throws:
 * a failure is one warning line through log-server. Called after every successful sign-in (password, the email link and
 * Google's callback, a sign-up that signs in at once). Without `supabase` it makes the request's own client when it runs.
 */
export function recordSignInLater(supabase?: Client): void {
  try {
    after(async () => {
      try {
        const client = supabase ?? (await createClient());
        const { error } = await client.rpc("record_sign_in");
        if (error) await serverLog("warn", "account.sign_in_record_failed", { code: error.code ?? "none" });
      } catch {
        await serverLog("warn", "account.sign_in_record_failed", { code: "thrown" }).catch(() => undefined);
      }
    });
  } catch {
    // outside a request (no after()): the sign-in is not counted, nothing else changes
  }
}
