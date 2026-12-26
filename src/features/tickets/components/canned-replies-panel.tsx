"use client";

import { useState } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { whatsappMessageUrl } from "@/features/whatsapp/templates";

type Reply = { id: string; name: string; body: string };

/**
 * TKT-04: the business's canned replies on a ticket. A reply is copied, or opened in WhatsApp (wa.me) to the ticket's
 * contact; nothing is sent from here.
 */
export function CannedRepliesPanel({ replies, phoneE164 }: { replies: Reply[]; phoneE164: string | null }) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(reply: Reply) {
    try {
      await navigator.clipboard.writeText(reply.body);
      setCopied(reply.id);
    } catch {
      setCopied(null);
    }
  }

  if (replies.length === 0) return <p className="text-sm text-ink-soft">אין תגובות מוכנות. בעלים ומנהלי מערכת מוסיפים אותן בהגדרות פניות השירות.</p>;
  return (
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
            </div>
          </li>
        );
      })}
    </ul>
  );
}
