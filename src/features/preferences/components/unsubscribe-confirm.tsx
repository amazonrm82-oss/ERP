"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { CheckIcon } from "@/components/ui/icons";

import { BASE_LOCALE, langQuery, localReply, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";

import { preferencesPagePath, unsubscribeSubmitPath, type PreferenceChannel } from "../model";

type Reply = { ok: true } | { ok: false; status?: string; message: string };

/**
 * CNS-09: the confirmation a message's unsubscribe link opens. Opening the page changes nothing (a link scanner that only
 * opens links never unsubscribes anyone); the button posts the unsubscribe.
 */
export function UnsubscribeConfirm({
  token,
  channel,
  full,
  locale = BASE_LOCALE,
}: {
  token: string;
  channel: PreferenceChannel;
  full: boolean;
  /** HEB-07: the page's language (the customer's, or the visitor's ?lang) */
  locale?: CustomerLocale;
}) {
  const tx = customerTexts(locale);
  const t = tx.prefs;
  // the preferences page in the same language
  const morePath = `${preferencesPagePath(token)}${langQuery(locale)}`;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);

  async function unsubscribe() {
    setError(null);
    setPending(true);
    try {
      const res = await fetch(unsubscribeSubmitPath(token), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const reply = (await res.json()) as Reply;
      if (reply.ok) setDone(true);
      else setError(localReply(t.replies, reply.status, reply.message));
    } catch {
      setError(tx.common.offline);
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <div ref={doneRef} tabIndex={-1} role="status" className="space-y-3 rounded-lg border border-line bg-surface p-5 text-center outline-none">
        <span aria-hidden="true" className="mx-auto flex size-12 items-center justify-center rounded-full bg-accent text-on-accent">
          <CheckIcon className="size-6" />
        </span>
        <p className="text-lead font-semibold">{t.unsubscribed}</p>
        <p className="text-md text-ink-soft">{t.unsubscribedLine}</p>
        {full ? (
          <Link href={morePath} className="inline-block text-md text-accent-strong underline underline-offset-2">
            {t.morePreferences}
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FormError message={error} />
      <p className="text-md">{t.unsubscribeIntro(channel)}</p>
      <p className="text-sm text-ink-soft">{t.unsubscribeNote}</p>
      <Button className="w-full" onClick={() => void unsubscribe()} disabled={pending}>
        {pending ? t.removing : t.unsubscribeButton}
      </Button>
      {full ? (
        <p className="text-center">
          <Link href={morePath} className="text-md text-accent-strong underline underline-offset-2">
            {t.morePreferences}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
