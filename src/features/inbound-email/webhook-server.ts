import "server-only";

import type { Json } from "@/lib/database.types";
import { createServiceClient } from "@/lib/supabase/service";

import { inboundEmailDomain, inboundEmailProvider } from "./providers/select";
import { inboundEmailRoute, type InboundEmailAnswer, type InboundEmailDb, type InboundRateAnswer } from "./webhook";

/**
 * CAP-14 / EML-03 / EML-04 (owner (524) ב; CLAUDE.md hard rule 5, wave 3 use (2)): the inbound email webhook. With the service
 * role it calls only public.email_inbound_rate_take() (first, its own short transaction), public.email_inbound() and, owner
 * (784) א, public.email_attachment_record(); its one Storage write is an upload (upsert off) to bucket record-files at a
 * path public.email_inbound minted for that attachment. No table is read or written directly. The client is made only after
 * the signature passed.
 */
function database(): InboundEmailDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    async rateTake(localPart) {
      const { data, error } = await supabase.rpc("email_inbound_rate_take", { p_local_part: localPart });
      if (error) throw new Error("rate failed");
      return (data ?? {}) as InboundRateAnswer;
    },
    async inbound(provider, localPart, email, senderAligned) {
      const { data, error } = await supabase.rpc("email_inbound", {
        p_provider: provider,
        p_local_part: localPart,
        p_email: email as Json,
        p_sender_aligned: senderAligned,
      });
      if (error) throw new Error("inbound failed");
      return (data ?? {}) as InboundEmailAnswer;
    },
    async upload(path, bytes, contentType) {
      const { error } = await supabase.storage.from("record-files").upload(path, bytes, { contentType, upsert: false });
      return !error;
    },
    async recordAttachment(id, outcome) {
      const { error } = await supabase.rpc("email_attachment_record", {
        p_attachment: id,
        p_outcome: outcome.outcome,
        p_code: outcome.outcome === "not_stored" ? outcome.code : null,
      });
      if (error) throw new Error("attachment record failed");
    },
  };
}

export const inboundEmailPost = (request: Request, provider: string) =>
  inboundEmailRoute(request, provider, { provider: inboundEmailProvider(), domain: inboundEmailDomain(), db: database });
