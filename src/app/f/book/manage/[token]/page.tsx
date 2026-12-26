import type { Metadata } from "next";
import { BookingPolicyNote } from "@/features/booking/components/booking-policy";
import { headers } from "next/headers";
import Link from "next/link";
import { cache } from "react";

import { buttonClasses } from "@/components/ui/button";
import { BackIcon, ForwardIcon } from "@/components/ui/icons";
import { BookingManageCancel, BookingManageChange, BookingManageConfirm } from "@/features/booking/components/booking-manage-actions";
import { bookingManagePath } from "@/features/booking/paths";
import { addDays, fromParam, localDate, meetingStarted, slotsByDay } from "@/features/booking/public";
import { getBookingManage } from "@/features/booking/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { customerFormat, isCustomerLocale, resolveCustomerLocale } from "@/features/customer-locale/locale";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { customerTexts } from "@/features/customer-locale/texts";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { zoneTime } from "@/lib/format";
import { BotPreviewPage } from "@/features/link-preview/components/bot-preview-page";
import { botPreviewMetadata } from "@/features/link-preview/bot-preview";
import { isPreviewBotRequest, loadBotPreview } from "@/features/link-preview/bot-request";
import { businessPreview, genericPreview, PREVIEW_TEXTS, previewTexts } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// WAB-05: the link's preview and the page share ONE read per request (booking_manage_public counts a view per sender)
// OPS-02 (owner (40) ב, (42) ד): the shared per-sender limit of the secret-link pages first (a sender over 120 "not found"
// answers in 10 minutes reads nothing), and a "not found" answer counts as one miss; once per request (this cache())
const loadManage = cache(async (token: string, from: string | null) =>
  guardPublicPage(async () => getBookingManage(token, from, clientIp(await headers()))),
);

/** WAB-05: the link's preview: "הפגישה שלך אצל <business>" and the logo; never the meeting's time or the customer. */
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  // WAB-05 follow-up (owner, 27 October 2026): a listed preview bot gets the business's display name and logo only; the page's
  // own read (which counts a view) never runs for it
  if (await isPreviewBotRequest()) return botPreviewMetadata("booking_manage", await loadBotPreview("booking_manage", (await params).token));
  const page = await loadManage((await params).token, fromParam((await searchParams).from));
  if (typeof page === "string") return genericPreview(PREVIEW_TEXTS.manage.what, PREVIEW_TEXTS.manage.description);
  // HEB-07 (backlog 17): in the language the page answers for its customer (English only for one who prefers it)
  const locale = page.locale === "en" ? "en" : "he";
  const t = previewTexts("manage", locale);
  return businessPreview({ ...t, business: page.business, logoUrl: logoPublicUrl(page.brand.logoPath) }, { locale });
}

// HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the meeting's contact or lead; Hebrew by default)
const messages = (t: ReturnType<typeof customerTexts>) => ({
  "not-found": t.manage.notFound,
  unavailable: t.manage.unavailable,
  "rate-limited": t.common.rateLimited,
  "not-configured": t.booking.notConfigured,
});

/**
 * CAL-10b: the customer's personal page for one booked meeting: its time, type and rep; cancel, or move it to
 * another free time of the page. No sign-in, no cookies; `?from=` is the week shown, `?at=` the picked new time.
 */
export default async function BookingManagePage({ params, searchParams }: Props) {
  const { token } = await params;
  // WAB-05 follow-up: a listed preview bot gets one line, and nothing of the page is read or counted
  if (await isPreviewBotRequest()) return <BotPreviewPage kind="booking_manage" state={await loadBotPreview("booking_manage", token)} />;
  const query = await searchParams;
  const page = await loadManage(token, fromParam(query.from));
  const locale = resolveCustomerLocale({ override: query.lang, answered: typeof page === "string" ? null : page.locale });
  const tx = customerTexts(locale);
  const b = tx.booking;
  const m = tx.manage;
  const f = customerFormat(locale);
  // links inside the page keep an explicit ?lang
  const langParam = typeof query.lang === "string" && isCustomerLocale(query.lang) ? `&lang=${query.lang}` : "";

  if (typeof page === "string") {
    return (
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {messages(tx)[page]}
          </p>
          <PublicPageFooter builtWith={false} locale={locale} />
        </main>
      </LocaleRoot>
    );
  }

  const logoUrl = logoPublicUrl(page.brand.logoPath);
  const base = bookingManagePath(token);
  const change = page.change;
  const weekHref = (from: string) => `${base}?from=${from}${langParam}`;
  const picked = change && typeof query.at === "string" && change.slots.includes(query.at) ? query.at : null;
  const days = change ? slotsByDay({ ...change, timeZone: page.timeZone }) : [];
  const prev = change && change.from > change.today ? (addDays(change.from, -7) < change.today ? change.today : addDays(change.from, -7)) : null;
  const next = change && addDays(change.from, 7) <= change.lastDay ? addDays(change.from, 7) : null;
  const when = `${f.longDay(localDate(page.startsAt, page.timeZone))}, ${zoneTime(new Date(page.startsAt), page.timeZone)}-${zoneTime(new Date(page.endsAt), page.timeZone)}`;
  const details = [page.meeting.name, page.rep && page.rep !== page.business ? m.withRep(page.rep) : null, b.format(page.meeting.format) || null, page.meeting.location].filter(Boolean);

  return (
    <BrandScope color={page.brand.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-xl px-5 py-10 sm:py-16">
          {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
          <LanguageSwitch locale={locale} path={`/f/book/manage/${encodeURIComponent(token)}`} query={query} />
          <PublicBrandHeader logoUrl={logoUrl} business={page.business} title={m.title(page.business)} locale={locale} />
          <div className="mt-4 rounded-lg border border-line bg-surface p-4">
            <p className={page.status === "cancelled" ? "text-lead font-semibold line-through" : "text-lead font-semibold"}>{when}</p>
            <p className="mt-1 text-md text-ink-soft">{details.join(" · ")}</p>
            {page.status === "cancelled" ? (
              <p role="status" className="mt-3 font-medium text-danger">
                {m.cancelledNote}
              </p>
            ) : null}
            {page.status === "past" ? <p className="mt-3 text-md text-ink-soft">{m.past}</p> : null}
          </div>

          {page.deposit && page.status !== "cancelled" ? (
            // CAL-16: the meeting's deposit; the provider's page opens in a new tab, without the referrer
            <section aria-labelledby="manage-deposit" className="mt-4 space-y-2 rounded-lg border border-line bg-surface p-4">
              <h2 id="manage-deposit" className="text-md font-semibold">
                {m.depositTitle(f.money(page.deposit.amountAgorot))}
              </h2>
              {page.deposit.state === "paid" ? (
                <p role="status" className="text-md">{m.depositPaid}</p>
              ) : page.deposit.payUrl ? (
                <a href={page.deposit.payUrl} target="_blank" rel="noopener noreferrer" className={buttonClasses("primary", "md")}>
                  {m.depositPay} <span className="sr-only">{tx.common.payNewWindow}</span>
                </a>
              ) : page.deposit.state === "closed" ? (
                <p className="text-md text-ink-soft">{m.depositClosed}</p>
              ) : (
                <p className="text-md text-ink-soft">{m.depositPreparing}</p>
              )}
            </section>
          ) : null}

          {page.policy && page.status === "planned" ? (
            // PKG-04: the cancellation policy, and a line when cancelling now is late
            <>
              <BookingPolicyNote policy={page.policy} texts={b} money={f.money} />
              {page.policyLateNow && !meetingStarted(page.startsAt) ? <p className="mt-2 text-md font-medium">{b.policyLateNow}</p> : null}
            </>
          ) : null}

          {page.status === "planned" && !meetingStarted(page.startsAt) ? (
            <div className="mt-6">
              <BookingManageConfirm token={token} locale={locale} />
            </div>
          ) : null}

          {page.status === "planned" && !page.canCancel ? (
            <div className="mt-6 space-y-1">
              <p className="text-md">{m.tooLate(m.notice(page.noticeHours))}</p>
              {page.callPhone ? (
                <p className="text-md">
                  {m.callToCancel}{" "}
                  <a href={`tel:${page.callPhone.replace(/[^\d+]/g, "")}`} dir="ltr" className="font-medium text-accent underline underline-offset-4">
                    {page.callPhone}
                  </a>
                </p>
              ) : null}
            </div>
          ) : null}

          {page.status === "planned" && page.canCancel ? (
            <div className="mt-6 space-y-6">
              <p className="text-sm text-ink-soft">{m.canChange(m.notice(page.noticeHours))}</p>
              {!picked ? <BookingManageCancel token={token} locale={locale} /> : null}
              {change ? (
                picked ? (
                  <section aria-labelledby="manage-new-time" className="space-y-4">
                    <div className="rounded-lg border border-line bg-surface p-4">
                      <h2 id="manage-new-time" className="text-lead font-semibold">
                        {m.newTime(`${f.longDay(localDate(picked, page.timeZone))}, ${zoneTime(new Date(picked), page.timeZone)}`)}
                      </h2>
                      <Link href={weekHref(change.from)} className="text-sm font-medium text-accent underline underline-offset-4">
                        {b.otherTime}
                      </Link>
                    </div>
                    <BookingManageChange token={token} startsAt={picked} timeZone={page.timeZone} business={page.business} backHref={weekHref(change.from)} locale={locale} />
                  </section>
                ) : (
                  <section aria-labelledby="manage-times" className="space-y-4">
                    <h2 id="manage-times" className="text-lead font-semibold">
                      {m.orOther}
                    </h2>
                    {days.every((d) => d.slots.length === 0) ? <p className="text-md text-ink-soft">{b.noTimes}</p> : null}
                    <ol className="space-y-4">
                      {days.map(({ day, slots }) =>
                        slots.length > 0 ? (
                          <li key={day}>
                            <h3 className="mb-2 text-md font-medium">{f.longDay(day)}</h3>
                            <ul className="flex flex-wrap gap-2">
                              {slots.map((slot) => (
                                <li key={slot}>
                                  <Link href={`${weekHref(change.from)}&at=${encodeURIComponent(slot)}`} className={buttonClasses("secondary", "sm", "min-w-20 tabular-nums")}>
                                    <span dir="ltr">{zoneTime(new Date(slot), page.timeZone)}</span>
                                    <span className="sr-only">, {f.longDay(day)}</span>
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          </li>
                        ) : null,
                      )}
                    </ol>
                    <nav aria-label={b.weeks} className="flex flex-wrap justify-between gap-2">
                      {prev ? (
                        <Link href={weekHref(prev)} className={buttonClasses("ghost", "sm")}>
                          <BackIcon className="size-4" aria-hidden="true" />
                          {b.prevWeek}
                        </Link>
                      ) : (
                        <span />
                      )}
                      {next ? (
                        <Link href={weekHref(next)} className={buttonClasses("ghost", "sm")}>
                          {b.nextWeek}
                          <ForwardIcon className="size-4" aria-hidden="true" />
                        </Link>
                      ) : null}
                    </nav>
                    <p className="text-sm text-ink-soft">{b.clock(page.timeZone)}</p>
                  </section>
                )
              ) : null}
            </div>
          ) : null}
          <PublicPageFooter builtWith={page.builtWith} locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}
