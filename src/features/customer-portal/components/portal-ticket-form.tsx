"use client";

import { useState, type FormEvent } from "react";

import { FormError } from "@/components/ui/feedback";
import { TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { HONEYPOT_FIELD } from "@/features/intake/fields";

import { PORTAL_TICKET_BODY_MAX, PORTAL_TICKET_SUBJECT_MAX, PORTAL_TICKET_TEXTS as T } from "../public";

type Reply = { ok: true } | { ok: false; reason: string; field?: "subject" | "body"; message?: string } | null;

/**
 * TKT-02 portal tickets (owner, 31 December 2026): the customer opens a support ticket from the portal, subject and text only
 * (no files). The page's own script posts it once; no cookies or visitor id. A hidden honeypot catches bots.
 */
export function PortalTicketForm({ submitPath }: { submitPath: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ subject?: string; body?: string }>({});
  const [sent, setSent] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const form = event.currentTarget;
    const data = new FormData(form);
    const subject = String(data.get("subject") ?? "").trim();
    const body = String(data.get("body") ?? "").trim();
    const errors: { subject?: string; body?: string } = {};
    if (!subject || [...subject].length > PORTAL_TICKET_SUBJECT_MAX) errors.subject = T.subjectError;
    if (!body || [...body].length > PORTAL_TICKET_BODY_MAX) errors.body = T.bodyError;
    setFieldError(errors);
    if (errors.subject || errors.body) return;
    setPending(true);
    try {
      const response = await fetch(submitPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject, body, website_url: String(data.get(HONEYPOT_FIELD) ?? "") || null }),
      });
      const reply = (await response.json().catch(() => null)) as Reply;
      if (reply?.ok) {
        form.reset();
        setSent(true);
        return;
      }
      if (reply?.reason === "invalid") setFieldError(reply.field === "body" ? { body: T.bodyError } : { subject: T.subjectError });
      else if (reply?.reason === "unavailable") setError(T.unavailable);
      else if (reply?.reason === "not_found") setError(T.notFound);
      else if (reply?.reason === "rate_limited" && reply.message) setError(reply.message);
      else setError(T.error);
    } catch {
      setError(T.error);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="portal-new-ticket" className="space-y-3 rounded-lg border border-line bg-surface px-4 py-4">
      <h2 id="portal-new-ticket" className="text-md font-semibold text-ink">
        {T.title}
      </h2>
      {sent ? (
        <p role="status" className="rounded-md bg-success-soft px-3 py-2.5 text-sm text-success">
          {T.sent}
        </p>
      ) : (
        <>
          <p className="text-sm text-ink-soft">{T.intro}</p>
          <form onSubmit={submit} className="relative space-y-4" noValidate>
            <TextField label={T.subject} name="subject" required maxLength={PORTAL_TICKET_SUBJECT_MAX} error={fieldError.subject} />
            <TextareaField label={T.body} name="body" required rows={5} maxLength={PORTAL_TICKET_BODY_MAX} error={fieldError.body} />
            {/* honeypot: hidden from people and from screen readers; bots fill it */}
            <div aria-hidden="true" className="absolute -start-[10000px] h-px w-px overflow-hidden">
              <label>
                Website
                <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
              </label>
            </div>
            <FormError message={error} />
            <SubmitButton pending={pending} pendingText={T.pending}>
              {T.submit}
            </SubmitButton>
          </form>
        </>
      )}
    </section>
  );
}
