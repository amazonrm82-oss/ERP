import { whatsappCloudProvider } from "@/features/whatsapp/cloud/select";
import type { WhatsAppCloudProvider } from "@/features/whatsapp/cloud/types";

import type { MessagingProvider } from "./types";

type Env = Record<string, string | undefined>;

/** Every call to the Cloud API ends within this (the adapter's own bound; the worker's lease is far longer). */
export const WHATSAPP_SEND_TIMEOUT_MS = 15_000;

/**
 * WA-03 outbound (owner (760) א): the messaging layer's WhatsApp adapter. Its name is the provider code public.messages keeps
 * ("whatsapp_cloud"), so the delivery statuses of the WA-03 webhook settle the messages it sent. It composes: the send
 * handler asks public.whatsapp_job_compose first and hands it `whatsappContent` (the number, the text or the template, and
 * the business's token decrypted in memory by the worker); it never reads a key or a table itself. Without a Cloud
 * provider (WHATSAPP_PROVIDER: only the fake, never on a production or preview deployment) it is no provider, so the
 * channel's jobs wait in the queue unclaimed.
 */
export function createWhatsAppCloudMessagingProvider(env: Env, cloud: WhatsAppCloudProvider | null = whatsappCloudProvider(env)): MessagingProvider | null {
  if (!cloud) return null;
  return {
    name: "whatsapp_cloud",
    channel: "whatsapp",
    composes: true,
    async send(message) {
      const content = message.whatsappContent;
      if (!content) return { ok: false, error: "nothing composed", final: true, notSent: true, code: "not_composed" };
      const { to, phoneNumberId, token } = content;
      const outgoing =
        content.kind === "text"
          ? { to, kind: "text" as const, text: content.text }
          : {
              to,
              kind: "template" as const,
              templateName: content.templateName,
              language: content.language,
              variables: content.variables,
              ...(content.buttonUrlSuffix ? { buttonUrlSuffix: content.buttonUrlSuffix } : {}),
            };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), WHATSAPP_SEND_TIMEOUT_MS);
      });
      try {
        const result = await Promise.race([cloud.sendMessage(phoneNumberId, token, outgoing), timeout]);
        // no answer in time: it may have reached Meta, so it is final and never sent again (kept 'unknown')
        if (result === null) return { ok: false, error: "timeout", final: true, code: "unknown_timeout" };
        if (result.ok) return { ok: true, providerId: result.messageId };
        return { ok: false, error: result.code, final: result.final, code: result.code, ...(result.notSent ? { notSent: true } : {}) };
      } catch {
        return { ok: false, error: "provider error", final: true, code: "unknown_error" };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
