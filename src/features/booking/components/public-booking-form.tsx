"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import { FormError } from "@/components/ui/feedback";
import { TextareaField, TextField } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { CalendarIcon, CheckIcon } from "@/components/ui/icons";
import { SubmitButton } from "@/components/ui/submit-button";
import { collectAttribution } from "@/features/intake/attribution";
import { HONEYPOT_FIELD, STARTED_AT_FIELD } from "@/features/intake/fields";
import { customerFormat, langQuery, localReply, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";
import type { BookingQuestion } from "@/lib/database.types";
import { zoneTime } from "@/lib/format";

import { bookingManagePath, bookingSubmitPath } from "../paths";
import { bookingIcs, localDate, type BookingConfirmation } from "../public";
import { BOOKING_ANSWER_MAX } from "../schema";

type Props = {
  token: string;
  // the business name the page shows, for the calendar file
  business: string;
  startsAt: string;
  timeZone: string;
  questions: BookingQuestion[];
  // the week view to go back to, for "choose another time"
  backHref: string;
  // HEB-07: the customer's language (Hebrew = as before)
  locale?: CustomerLocale;
  // CAL-16: a waitlist request for this local day (YYYY-MM-DD) instead of a booking of `startsAt`
  waitlistOn?: string | null;
};

type Reply =
  | { ok: true; confirmation?: BookingConfirmation | null; waitlisted?: { wantedOn: string } | null }
  | { ok: false; message: string; code?: string; field?: string; slotTaken?: boolean };

/** CAL-10: the booker's details and answers for one picked time; posts to /api/forms/booking/<token>. */
export function PublicBookingForm({ token, business, startsAt, timeZone, questions, backHref, locale = "he", waitlistOn = null }: Props) {
  const b = customerTexts(locale).booking;
  const [startedAt] = useState(() => Date.now());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ message: string; slotTaken?: boolean } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<BookingConfirmation | "spam" | null>(null);
  const [waitlisted, setWaitlisted] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const wrong: Record<string, string> = {};
    if (!value("full_name")) wrong.full_name = b.nameRequired;
    if (value("phone").replace(/\D/g, "").length < 9) wrong.phone = b.phoneInvalid;
    for (const q of questions) {
      if (q.required && !value(`answer_${q.id}`)) wrong[`answer_${q.id}`] = b.answerRequired;
    }
    setFieldErrors(wrong);
    if (Object.keys(wrong).length > 0) {
      // the first wrong field gets focus, and with it its label and message are read out
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setPending(true);
    try {
      const res = await fetch(bookingSubmitPath(token), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // CAP-02: UTM, click ids, referrer and landing page, from this page's address
          ...collectAttribution(window.location.href, document.referrer),
          ...(waitlistOn ? { waitlist_on: waitlistOn } : { starts_at: startsAt }),
          full_name: value("full_name"),
          phone: value("phone"),
          email: value("email"),
          answers: Object.fromEntries(questions.map((q) => [q.id, value(`answer_${q.id}`)])),
          [HONEYPOT_FIELD]: value(HONEYPOT_FIELD),
          [STARTED_AT_FIELD]: startedAt,
        }),
      });
      const reply = (await res.json()) as Reply;
      if (!reply.ok) {
        if (reply.field && reply.field !== "answers") setFieldErrors({ [reply.field]: localReply(b.replies, reply.field, reply.message, "invalid") });
        else setError({ message: localReply(b.replies, reply.code ?? (reply.slotTaken ? "slotTaken" : undefined), reply.message), slotTaken: reply.slotTaken });
      } else if (waitlistOn) {
        setWaitlisted(true);
      } else {
        setDone(reply.confirmation ?? "spam");
      }
    } catch {
      setError({ message: customerTexts(locale).common.offline });
    } finally {
      setPending(false);
    }
  }

  if (waitlisted && waitlistOn) return <Waitlisted day={waitlistOn} locale={locale} />;
  if (done) {
    return <Booked confirmation={done === "spam" ? null : done} business={business} startsAt={startsAt} timeZone={timeZone} locale={locale} />;
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error ? (
        <div className="space-y-2">
          <FormError message={error.message} />
          {error.slotTaken ? (
            <a href={backHref} className="text-sm font-medium text-accent underline underline-offset-4">
              {b.otherTime}
            </a>
          ) : null}
        </div>
      ) : null}
      <TextField label={b.fullName} name="full_name" required autoComplete="name" maxLength={200} error={fieldErrors.full_name} />
      <TextField label={b.phone} name="phone" type="tel" required autoComplete="tel" inputMode="tel" dir="ltr" maxLength={40} error={fieldErrors.phone} />
      <TextField label={b.emailOptional} name="email" type="email" autoComplete="email" dir="ltr" maxLength={254} error={fieldErrors.email} />
      {questions.map((q) => (
        <TextareaField
          key={q.id}
          label={q.required ? q.label : b.optional(q.label)}
          name={`answer_${q.id}`}
          required={q.required}
          rows={2}
          maxLength={BOOKING_ANSWER_MAX}
          error={fieldErrors[`answer_${q.id}`]}
        />
      ))}
      {/* honeypot: hidden from people and from screen readers; bots fill it */}
      <div aria-hidden="true" className="absolute -start-[10000px] h-px w-px overflow-hidden">
        <label>
          Website
          <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <SubmitButton pending={pending} pendingText={waitlistOn ? b.waitlistSubmitting : b.submitting} className="w-full">
        {waitlistOn ? b.waitlistSubmit : b.submit}
      </SubmitButton>
    </form>
  );
}

/**
 * The confirmation on screen (a booking, or a change through the personal link). Focus moves to it, so a screen
 * reader reads it out. CAL-10b: it shows the personal link to cancel or change, which is answered only now.
 */
export function Booked({
  confirmation,
  business,
  startsAt,
  timeZone,
  heading,
  locale = "he",
}: {
  confirmation: BookingConfirmation | null;
  business: string;
  startsAt: string;
  timeZone: string;
  heading?: string;
  locale?: CustomerLocale;
}) {
  const b = customerTexts(locale).booking;
  const f = customerFormat(locale);
  const ref = useRef<HTMLDivElement>(null);
  const [origin] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));
  // HEB-07: a booking made on the English page keeps its personal link in English (the booking may have no known customer)
  const manageHref = confirmation?.manageToken ? `${bookingManagePath(confirmation.manageToken)}${langQuery(locale)}` : null;
  // one UID per confirmation, so downloading twice updates the same calendar entry
  const [uid] = useState(() => crypto.randomUUID());
  useEffect(() => ref.current?.focus(), []);
  const zone = confirmation?.timeZone ?? timeZone;
  const start = confirmation?.startsAt ?? startsAt;
  const when = `${f.longDay(localDate(start, zone))}, ${zoneTime(new Date(start), zone)}${confirmation ? `-${zoneTime(new Date(confirmation.endsAt), zone)}` : ""}`;
  return (
    <div ref={ref} tabIndex={-1} role="status" className="rounded-lg border border-line bg-surface p-5 text-center outline-none">
      <span aria-hidden="true" className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-accent text-on-accent">
        <CheckIcon className="size-6" />
      </span>
      <p className="text-lead font-semibold">{heading ?? b.booked}</p>
      <p className="mt-2 text-md">{when}</p>
      {confirmation ? (
        <p className="mt-1 text-md text-ink-soft">
          {confirmation.meeting.name}
          {confirmation.rep ? b.with(confirmation.rep) : ""} · {b.format(confirmation.meeting.format)}
          {confirmation.meeting.location ? ` · ${confirmation.meeting.location}` : ""}
        </p>
      ) : null}
      {confirmation ? (
        <Button variant="secondary" className="mt-4" onClick={() => downloadIcs(bookingIcs(confirmation, business, uid), b.icsName)}>
          <CalendarIcon className="size-4" aria-hidden="true" />
          {b.addToCalendar}
        </Button>
      ) : null}
      {confirmation?.deposit ? (
        // CAL-16: the deposit is paid on the personal page (its link waits there once the provider made it)
        <p className="mt-3 text-sm">
          {b.deposit(f.money(confirmation.deposit.amountAgorot))} {confirmation.deposit.state === "pending" ? b.depositPending : b.depositNotMade}
        </p>
      ) : null}
      {manageHref ? (
        <div className="mt-4 space-y-1 rounded-md border border-line p-3 text-sm">
          <p className="font-medium">{b.personalLink}</p>
          <a href={manageHref} dir="ltr" className="block break-all text-accent underline underline-offset-4">
            {origin}
            {manageHref}
          </a>
          <p className="text-ink-soft">{b.keepLink}</p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-ink-soft">{b.keepDetails}</p>
      )}
    </div>
  );
}

/** CAL-16: the waitlist request was taken; focus moves here so a screen reader reads it out. */
function Waitlisted({ day, locale }: { day: string; locale: CustomerLocale }) {
  const b = customerTexts(locale).booking;
  const f = customerFormat(locale);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div ref={ref} tabIndex={-1} role="status" className="rounded-lg border border-line bg-surface p-5 text-center outline-none">
      <span aria-hidden="true" className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-accent text-on-accent">
        <CheckIcon className="size-6" />
      </span>
      <p className="text-lead font-semibold">{b.waitlisted}</p>
      <p className="mt-2 text-md">{f.longDay(day)}</p>
      <p className="mt-2 text-sm text-ink-soft">{b.waitlistedNote}</p>
    </div>
  );
}

/** Saves the calendar file (.ics); calendar apps on phones and computers open it to add the meeting. */
function downloadIcs(ics: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
