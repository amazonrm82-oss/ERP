import "server-only";

import { after } from "next/server";

import { secretKeyring } from "@/features/integrations/keys-server";
import type { Json } from "@/lib/database.types";
import { createServiceClient } from "@/lib/supabase/service";

import type { Claimed, ReceiveAnswer, TiktokLeadsDb, TiktokLeadsDeps } from "./core";
import { tiktokLeadsProvider } from "./provider/select";
import { tiktokSweep } from "./sweep";
import { tiktokWebhook } from "./webhook";

/**
 * CAP-13 (owner, 23 December 2026, answer (818) א; CLAUDE.md hard rule 5): the TikTok Lead Generation webhook and its
 * sweep. With the service role it calls only public.tiktok_lead_receive(), public.tiktok_lead_claim() and
 * public.tiktok_lead_finish(); no table is read or written directly. The client is made only after the signature (or the
 * sweep's shared secret) passed.
 */
function database(): TiktokLeadsDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    async receive(advertiserId, leads) {
      const { data, error } = await supabase.rpc("tiktok_lead_receive", { p_advertiser: advertiserId, p_leads: leads as unknown as Json });
      if (error) throw new Error("receive failed");
      return data as unknown as ReceiveAnswer;
    },
    async claim(limit, ids) {
      const { data, error } = await supabase.rpc("tiktok_lead_claim", { p_limit: limit, p_ids: ids });
      if (error) throw new Error("claim failed");
      return Array.isArray(data) ? (data as unknown as Claimed[]) : [];
    },
    async finish(arrival, lease, lead, failure) {
      const { data, error } = await supabase.rpc("tiktok_lead_finish", {
        p_arrival: arrival,
        p_lease: lease,
        p_lead: lead as unknown as Json,
        p_error: failure,
      });
      if (error) return "error";
      return typeof data === "string" ? data : "error";
    },
  };
}

const deps = (): TiktokLeadsDeps => ({
  db: database,
  provider: tiktokLeadsProvider(),
  keys: secretKeyring(),
  defer: (work) => after(work),
});

export const tiktokLeadsWebhook = (request: Request) => tiktokWebhook(request, deps());
export const tiktokLeadsSweep = (request: Request) => tiktokSweep(request, deps());
