"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { customerTexts } from "@/features/customer-locale/texts";
import type { CustomerLocale } from "@/features/customer-locale/locale";
import type { ActionResult } from "@/lib/action-result";

import { bookingManageSubmitPath } from "../paths";
import { confirmationFrom, type BookingConfirmation } from "../public";
import { Booked } from "./public-booking-form";

type Reply = { ok: true; cancelled?: true; confirmed?: true; confirmation?: unknown } | { ok: false; message: string; slotTaken?: boolean; tooLate?: boolean };

// HEB-07: an English page shows its own words; the route's own Hebrew message is kept for a Hebrew page
const said = (locale: CustomerLocale, message: string, slotTaken?: boolean) =>
  locale === "he" ? message : slotTaken ? (customerTexts(locale).booking.replies?.slot_taken ?? message) : (customerTexts(locale).booking.replies?.failed ?? message);

async function post(token: string, body: Record<string, unknown>, locale: CustomerLocale = "he"): Promise<Reply> {
  try {
    const res = await fetch(bookingManageSubmitPath(token), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return (await res.json()) as Reply;
  } catch {
    return { ok: false, message: customerTexts(locale).common.offline };
  }
}

/** CAL-12 (owner (177) ב): the customer confirms the meeting through the personal link. */
export function BookingManageConfirm({ token, locale = "he" }: { token: string; locale?: CustomerLocale }) {
  const m = customerTexts(locale).manage;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function confirm() {
    setPending(true);
    setError(null);
    const reply = await post(token, { action: "confirm" }, locale);
    setPending(false);
    if (reply.ok) setDone(true);
    else setError(said(locale, reply.message));
  }

  if (done) {
    return (
      <p role="status" className="text-md font-medium text-success">
        {m.confirmed}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <FormError message={error} />
      <Button className="w-full" onClick={confirm} loading={pending} disabled={pending}>
        {m.confirm}
      </Button>
    </div>
  );
}

/** CAL-10b: cancels the meeting through the personal link, after asking; the page then shows it cancelled. */
export function BookingManageCancel({ token, locale = "he" }: { token: string; locale?: CustomerLocale }) {
  const router = useRouter();
  const m = customerTexts(locale).manage;
  async function cancel(): Promise<ActionResult> {
    const reply = await post(token, { action: "cancel" }, locale);
    return reply.ok ? { ok: true } : { ok: false, message: said(locale, reply.message) };
  }
  return (
    <ConfirmButton
      variant="danger"
      size="md"
      title={m.cancelTitle}
      description={m.cancelDescription}
      confirmLabel={m.cancel}
      action={cancel}
      onDone={() => router.refresh()}
    >
      {m.cancel}
    </ConfirmButton>
  );
}

/** CAL-10b: moves the meeting to the picked time (a cancel and a new booking); shows the new confirmation. */
export function BookingManageChange({
  token,
  startsAt,
  timeZone,
  business,
  backHref,
  locale = "he",
}: {
  token: string;
  startsAt: string;
  timeZone: string;
  business: string;
  backHref: string;
  locale?: CustomerLocale;
}) {
  const m = customerTexts(locale).manage;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; slotTaken?: boolean } | null>(null);
  const [done, setDone] = useState<BookingConfirmation | null>(null);

  async function change() {
    setPending(true);
    setError(null);
    const reply = await post(token, { action: "change", starts_at: startsAt }, locale);
    setPending(false);
    if (!reply.ok) {
      setError({ message: said(locale, reply.message, reply.slotTaken), slotTaken: reply.slotTaken });
      return;
    }
    const confirmation = confirmationFrom(reply.confirmation);
    if (confirmation) setDone(confirmation);
    else setError({ message: m.changeFailed });
  }

  if (done) {
    return <Booked confirmation={done} business={business} startsAt={startsAt} timeZone={timeZone} heading={customerTexts(locale).booking.moved} locale={locale} />;
  }
  return (
    <div className="space-y-3">
      {error ? (
        <div className="space-y-2">
          <FormError message={error.message} />
          {error.slotTaken ? (
            <a href={backHref} className="text-sm font-medium text-accent underline underline-offset-4">
              {customerTexts(locale).booking.otherTime}
            </a>
          ) : null}
        </div>
      ) : null}
      <Button className="w-full" onClick={change} loading={pending} disabled={pending}>
        {m.change}
      </Button>
      <p className="text-sm text-ink-soft">{m.changeNote}</p>
    </div>
  );
}
