"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { CheckIcon } from "@/components/ui/icons";

import { WAITLIST_STOP_TEXTS, waitlistStopSubmitPath } from "../waitlist-email";

type Reply = { ok: true } | { ok: false; message: string };

/**
 * LND-13's sender (owner (491) א): the page the unsubscribe link of the landing waitlist's email opens. Opening it changes
 * nothing (a link scanner never takes anyone off the list); the button posts the removal.
 */
export function WaitlistStopConfirm({ token, plan, removed }: { token: string; plan: string; removed: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(removed);
  const doneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done && !removed) doneRef.current?.focus();
  }, [done, removed]);

  async function stop() {
    setError(null);
    setPending(true);
    try {
      const res = await fetch(waitlistStopSubmitPath(token), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const reply = (await res.json()) as Reply;
      if (reply.ok) setDone(true);
      else setError(reply.message);
    } catch {
      setError(WAITLIST_STOP_TEXTS.offline);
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
        <p className="text-lead font-semibold">{WAITLIST_STOP_TEXTS.removed}</p>
        <p className="text-md text-ink-soft">{WAITLIST_STOP_TEXTS.removedLine}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-md">{WAITLIST_STOP_TEXTS.intro(plan)}</p>
      <FormError message={error} />
      <Button onClick={stop} disabled={pending} className="w-full sm:w-auto">
        {pending ? WAITLIST_STOP_TEXTS.pending : WAITLIST_STOP_TEXTS.button}
      </Button>
    </div>
  );
}
