"use client";

import { useState, type FormEvent } from "react";

import { FormError } from "@/components/ui/feedback";
import { TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { CustomerLocale } from "@/features/customer-locale/locale";

import { NPS_COMMENT_MAX } from "../public";
import { npsTexts } from "../texts";

const SCORES = Array.from({ length: 11 }, (_, i) => i);

/**
 * RET-03 follow-up (owner (923) א, (976) ב): the customer picks a score 0..10 (a radio group: each number a large touch
 * target, keyboard reachable) and may add a comment of up to 500 characters; the page's own script posts them once.
 */
export function PublicNpsForm({ submitPath, business, locale }: { submitPath: string; business: string; locale: CustomerLocale }) {
  const t = npsTexts(locale);
  const [score, setScore] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ score?: string; comment?: string }>({});
  const [done, setDone] = useState<"saved" | "answered" | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const comment = String(new FormData(event.currentTarget).get("comment") ?? "").trim();
    const errors: { score?: string; comment?: string } = {};
    if (score === null) errors.score = t.chooseScore;
    if ([...comment].length > NPS_COMMENT_MAX) errors.comment = t.commentTooLong(NPS_COMMENT_MAX);
    setFieldError(errors);
    if (errors.score || errors.comment) return;
    setPending(true);
    try {
      const response = await fetch(submitPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score, comment: comment === "" ? null : comment }),
      });
      const reply = (await response.json().catch(() => null)) as
        | { ok: true; status: "saved" | "answered" }
        | { ok: false; reason: string; field?: "score" | "comment"; message?: string }
        | null;
      if (reply?.ok) {
        setDone(reply.status);
        return;
      }
      if (reply && reply.reason === "invalid") {
        setFieldError(reply.field === "comment" ? { comment: t.commentTooLong(NPS_COMMENT_MAX) } : { score: t.chooseScore });
        return;
      }
      if (reply && reply.reason === "not_found") setError(t.notFound);
      else if (reply && reply.reason === "rate_limited" && reply.message) setError(reply.message);
      else setError(t.error);
    } catch {
      setError(t.error);
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <p role="status" className="rounded-md bg-success-soft px-4 py-3 text-md text-success">
        {done === "saved" ? t.thanks : t.answered}
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <fieldset aria-describedby={fieldError.score ? "nps-score-error" : "nps-scale"} className="space-y-3">
        <legend className="text-md font-medium">{t.question(business)}</legend>
        <p id="nps-scale" className="text-sm text-ink-soft">
          {t.scaleLow} · {t.scaleHigh}
        </p>
        <div role="radiogroup" aria-label={t.scoreLegend} className="grid grid-cols-6 gap-2 sm:grid-cols-11" dir="ltr">
          {SCORES.map((n) => (
            <label
              key={n}
              className="flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-line-strong bg-surface text-md font-medium has-checked:border-accent has-checked:bg-accent has-checked:text-on-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
            >
              <input
                type="radio"
                name="score"
                value={n}
                checked={score === n}
                onChange={() => setScore(n)}
                className="sr-only"
              />
              {n}
            </label>
          ))}
        </div>
        {fieldError.score ? (
          <p id="nps-score-error" role="alert" className="text-sm text-danger">
            {fieldError.score}
          </p>
        ) : null}
      </fieldset>
      <TextareaField
        label={t.commentLabel}
        name="comment"
        rows={4}
        maxLength={NPS_COMMENT_MAX}
        hint={t.commentHint(NPS_COMMENT_MAX)}
        error={fieldError.comment}
      />
      <FormError message={error} />
      <SubmitButton pending={pending} pendingText={t.pending}>
        {t.submit}
      </SubmitButton>
    </form>
  );
}
