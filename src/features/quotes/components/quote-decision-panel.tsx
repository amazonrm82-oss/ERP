"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, TextareaField, TextField } from "@/components/ui/field";

import { HebrewPart, LegalTranslation } from "@/features/customer-locale/components/locale-root";
import { localReply, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";
import { ORDER_ACCEPT_WORDING } from "@/features/orders/public";

import { ACCEPT_WORDING, REASON_MAX, type DecisionBody } from "../decision";
import { SignaturePad } from "./signature-pad";

// ORD-05: the same panel answers a quote (QUO-09) or an order (its own route and DRAFT wording)
type Subject = "quote" | "order";
// QUO-08: the customer's choice of optional lines and the total shown for it (quotes only); null = the choice cannot be accepted
type Choice = { optionalKeys: number[]; acceptedTotalAgorot: number };
// SGN-07: the reply of whoever receives the answer (the customer's route, or the rep's in-person action)
export type DecisionReply = { ok: boolean; status?: string; message: string };
type Props = {
  token?: string;
  fingerprint: string;
  subject?: Subject;
  choice?: Choice | null;
  // SGN-07: in-person signing: accept or (owner (290) ב) decline, posted through the rep's own action, with its own evidence
  // line and done view
  send?: (body: DecisionBody) => Promise<DecisionReply>;
  evidence?: string;
  done?: (reply: DecisionReply) => ReactNode;
  // HEB-07: the customer's language (Hebrew = as before)
  locale?: CustomerLocale;
};

const SUBJECT: Record<Subject, { route: string; wording: string; title: string; decline: string }> = {
  quote: { route: "quote", wording: ACCEPT_WORDING, title: "התשובה שלך להצעה", decline: "דחיית ההצעה" },
  order: { route: "order", wording: ORDER_ACCEPT_WORDING, title: "התשובה שלך להזמנה", decline: "דחיית ההזמנה" },
};
type Mode = "choose" | "accept" | "decline";

/**
 * QUO-09: on the customer's page of a quote that waits for an answer: accept and sign (full name, ID optional, a drawn or
 * typed signature, the checkbox) or decline with an optional reason. The answer names the fingerprint of the version shown,
 * so it applies to exactly what the customer read.
 */
export function QuoteDecisionPanel({ token, fingerprint, subject = "quote", choice, send, evidence, done, locale = "he" }: Props) {
  const w = customerTexts(locale).decision;
  // the binding wording stays the recorded Hebrew one (its version is kept with the decision); an English page adds a
  // draft translation under it
  const texts =
    locale === "he"
      ? SUBJECT[subject]
      : { ...SUBJECT[subject], title: subject === "quote" ? w.quoteTitle : w.orderTitle, decline: subject === "quote" ? w.quoteDecline : w.orderDecline };
  const wordingTranslation = subject === "quote" ? w.wordingTranslation : w.orderWordingTranslation;
  const said = (answer: DecisionReply) => localReply(w.replies, answer.status, answer.message);
  const router = useRouter();
  const ids = useId();
  const [mode, setMode] = useState<Mode>("choose");
  const [name, setName] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [kind, setKind] = useState<"drawn" | "typed">("drawn");
  const [image, setImage] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<DecisionReply | null>(null);
  const [pending, startTransition] = useTransition();

  const canAccept = name.trim().length >= 2 && agreed && (kind === "typed" || image !== null) && choice !== null;

  function submit(body: DecisionBody) {
    setError(null);
    startTransition(async () => {
      try {
        let answer: DecisionReply;
        if (send) {
          answer = await send(body);
        } else {
          const response = await fetch(`/api/forms/${texts.route}/${encodeURIComponent(token ?? "")}/decide`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          answer = (await response.json()) as DecisionReply;
        }
        if (answer.ok) {
          setNotice({ ...answer, message: said(answer) });
          router.refresh();
          return;
        }
        setError(said(answer));
        // a newer version came in, or someone already answered: show the page as it is now
        if (answer.status === "changed" || answer.status === "already_decided") router.refresh();
      } catch {
        setError(customerTexts(locale).common.offline);
      }
    });
  }

  if (notice) return done ? <>{done(notice)}</> : <FormNotice message={notice.message} className="print:hidden" />;

  return (
    <section aria-labelledby={`${ids}-title`} className="space-y-4 rounded-lg border border-line bg-surface p-4 print:hidden sm:p-6">
      <h2 id={`${ids}-title`} className="text-lg font-semibold text-ink">
        {texts.title}
      </h2>
      {mode === "choose" ? (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setMode("accept")}>{w.acceptSign}</Button>
          <Button variant="secondary" onClick={() => setMode("decline")}>
            {texts.decline}
          </Button>
        </div>
      ) : mode === "accept" ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canAccept) return;
            submit({
              decision: "accepted",
              fingerprint,
              signerName: name.trim(),
              idNumber: idNumber.trim() || null,
              signatureKind: kind,
              signatureImage: kind === "drawn" ? image : null,
              agreed: true,
              ...(choice ? { optionalKeys: choice.optionalKeys, acceptedTotalAgorot: choice.acceptedTotalAgorot } : {}),
            });
          }}
        >
          <TextField label={w.fullName} required value={name} onChange={(event) => setName(event.currentTarget.value)} autoComplete="name" maxLength={120} />
          <TextField
            label={w.idOptional}
            value={idNumber}
            onChange={(event) => setIdNumber(event.currentTarget.value)}
            inputMode="numeric"
            dir="ltr"
            maxLength={12}
          />
          <fieldset className="space-y-2">
            <legend id={`${ids}-sig`} className="text-md font-medium text-ink">
              {w.signature}
            </legend>
            <div className="flex flex-wrap gap-4 text-md">
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" checked={kind === "drawn"} onChange={() => setKind("drawn")} />
                {w.drawn}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="kind" checked={kind === "typed"} onChange={() => setKind("typed")} />
                {w.typed}
              </label>
            </div>
            {kind === "drawn" ? (
              <SignaturePad labelId={`${ids}-sig`} onChange={setImage} clearLabel={w.clearSignature} />
            ) : (
              <p className="rounded-md border border-line-control px-3 py-4 text-lg text-ink">
                <bdi>{name.trim() || w.namePlaceholder}</bdi>
              </p>
            )}
          </fieldset>
          {/* DRAFT wording until the lawyer edits it (ACCEPT_WORDING, ORDER_ACCEPT_WORDING) */}
          {/* HEB-07: the wording stays Hebrew (a registered version); on an English page it is marked as a Hebrew part */}
          <HebrewPart locale={locale}>
            <Checkbox label={texts.wording} checked={agreed} onChange={(event) => setAgreed(event.currentTarget.checked)} />
          </HebrewPart>
          {/* owner (680) ב: the draft translation, and that the Hebrew wording above is the binding one */}
          <LegalTranslation locale={locale}>{wordingTranslation}</LegalTranslation>
          <p className="text-sm text-ink-soft">{evidence ?? w.evidence}</p>
          <FormError message={error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={pending} disabled={!canAccept}>
              {w.acceptSign}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode("choose")} disabled={pending}>
              {w.back}
            </Button>
          </div>
        </form>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit({ decision: "rejected", fingerprint, reason: reason.trim() || null });
          }}
        >
          <TextareaField
            label={w.reason}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            maxLength={REASON_MAX}
            rows={3}
          />
          <FormError message={error} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" loading={pending}>
              {texts.decline}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode("choose")} disabled={pending}>
              {w.back}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
