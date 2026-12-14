import "server-only";

import type { Json } from "@/lib/database.types";
import { createServiceClient } from "@/lib/supabase/service";

import { verifyRoute, webhookRoute, type InboundAnswer, type RateAnswer, type WhatsAppDb, type WhatsAppWebhookDeps } from "./webhook";

/**
 * WA-03 (owner (523) א; CLAUDE.md hard rule 5, wave 3 use (2)): the WhatsApp Cloud webhook. With the service role it calls
 * only public.whatsapp_inbound_rate_take() (first, its own short transaction) and public.whatsapp_inbound(); no table is read or written directly. The client is made only after the signature passed.
 */
function database(): WhatsAppDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    async rateTake(phoneNumberId, items) {
      const { data, error } = await supabase.rpc("whatsapp_inbound_rate_take", { p_phone_number_id: phoneNumberId, p_n: items });
      if (error) throw new Error("rate failed");
      return (data ?? {}) as RateAnswer;
    },
    async inbound(phoneNumberId, messages, statuses) {
      const { data, error } = await supabase.rpc("whatsapp_inbound", {
        p_phone_number_id: phoneNumberId,
        p_messages: messages as unknown as Json,
        p_statuses: statuses as unknown as Json,
      });
      if (error) throw new Error("inbound failed");
      return (data ?? {}) as InboundAnswer;
    },
  };
}

const deps = (): WhatsAppWebhookDeps => ({ env: process.env, db: database });

export const whatsappVerify = (request: Request) => verifyRoute(request, deps());
export const whatsappWebhookPost = (request: Request) => webhookRoute(request, deps());
