"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { SelectField } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { whatsappMessageUrl } from "@/features/whatsapp/templates";

import { logCannedReplyAction } from "../actions";
import { TICKET_CHANNEL_LABELS, TICKET_CHANNELS, type TicketChannel } from "../model";

type Reply = { id: string; name: string; body: string };

/**
 * TKT-04: the business's canned replies on a ticket. A reply is copied, or opened in WhatsApp (wa.me) to the ticket's
 * contact; nothing is sent from here. Owner (981) ג: "רישום כתשובה" logs a reply as given to the customer (the ticket's
 * reply log); copying or opening WhatsApp alone logs nothing.
 */
export function CannedRepliesPanel({
  orgId,
  ticketId,
  replies,
  phoneE164,
  canLog,
}: {
  orgId: string;
  ticketId: string;
  replies: Reply[];
  phoneE164: string | null;
  canLog: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  const [channel, setChannel] = useState<TicketChannel>(phoneE164 ? "whatsapp" : "phone");
  const [pending, startTransition] = useTransition();

  async function copy(reply: Reply) {
    try {
      await navigator.clipboard.writeText(reply.body);
      setCopied(reply.id);
    } catch {
      setCopied(null);
    }
  }

  function log(reply: Reply) {
    startTransition(async () => {
      const result = await logCannedReplyAction(orgId, ticketId, reply.id, channel);
      if (result.ok) {
        toast(result.message ?? "התשובה נרשמה.");
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    });
  }

  if (replies.length === 0) return <p className="text-sm text-ink-soft">אין תגובות מוכנות. בעלים ומנהלי מערכת מוסיפים אותן בהגדרות פניות השירות.</p>;
  return (
    <div className="space-y-3">
      {canLog ? (
        <SelectField label="ערוץ לרישום התשובה" name="canned_channel" value={channel} onChange={(e) => setChannel(e.target.value as TicketChannel)}>
          {TICKET_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {TICKET_CHANNEL_LABELS[c]}
            </option>
          ))}
        </SelectField>
      ) : null}
      <ul className="divide-y divide-line">
        {replies.map((reply) => {
          const wa = whatsappMessageUrl(phoneE164, reply.body);
          return (
            <li key={reply.id} className="space-y-2 py-3">
              <p className="font-medium text-ink">{reply.name}</p>
              <p className="whitespace-pre-line text-sm text-ink-soft">{reply.body}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void copy(reply)}>
                  {copied === reply.id ? "הועתק" : "העתקה"}
                </Button>
                {wa ? (
                  <a className={buttonClasses("ghost", "sm")} href={wa} target="_blank" rel="noopener noreferrer">
                    פתיחה ב-WhatsApp<span className="sr-only"> (נפתח בחלון חדש)</span>
                  </a>
                ) : null}
                {canLog ? (
                  <Button variant="ghost" size="sm" disabled={pending} onClick={() => log(reply)}>
                    רישום כתשובה<span className="sr-only">: {reply.name}</span>
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
