import type { Metadata } from "next";
import { BookingPolicyNote } from "@/features/booking/components/booking-policy";
import { hoursLines } from "@/features/branches/model";
import { headers } from "next/headers";
import Link from "next/link";
import { cache } from "react";

import { buttonClasses } from "@/components/ui/button";
import { BackIcon, ForwardIcon } from "@/components/ui/icons";
import { PublicBookingForm } from "@/features/booking/components/public-booking-form";
import { LocalePrivacyNotice } from "@/features/customer-locale/components/privacy-notice";
import { publicBookingPath } from "@/features/booking/paths";
import { addDays, fromParam, slotsByDay } from "@/features/booking/public";
import { getPublicBooking } from "@/features/booking/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { customerFormat, isCustomerLocale, resolveCustomerLocale, typedDir } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { zoneTime } from "@/lib/format";
import { BotPreviewPage } from "@/features/link-preview/components/bot-preview-page";
import { botPreviewMetadata } from "@/features/link-preview/bot-preview";
import { isPreviewBotRequest, loadBotPreview } from "@/features/link-preview/bot-request";
import { businessPreview, genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// WAB-05: the link's preview and the page share ONE read per request (booking_page_public counts a view per sender)
const loadBooking = cache(async (token: string, from: string | null) => getPublicBooking(token, from, clientIp(await headers())));

/** WAB-05: the link's preview: "קביעת תור אצל <business>", the page's title and meeting, and the logo. */
export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  // WAB-05 follow-up (owner, 27 October 2026): a listed preview bot gets the business's display name and logo only; the page's
  // own read (which counts a view) never runs for it
  if (await isPreviewBotRequest()) return botPreviewMetadata("booking", await loadBotPreview("booking", (await params).token));
  const page = await loadBooking((await params).token, fromParam((await searchParams).from));
  const t = PREVIEW_TEXTS.booking;
  if (typeof page === "string") return genericPreview(t.what, t.description);
  if ("noReps" in page) return businessPreview({ ...t, business: page.business, logoUrl: logoPublicUrl(page.brand.logoPath), description: `${page.title}. ${t.description}` });
  const what = [page.title, page.meeting.name !== page.title ? page.meeting.name : null, `${page.meeting.durationMinutes} דקות`].filter(Boolean).join(" · ");
  return businessPreview({ ...t, business: page.business, logoUrl: logoPublicUrl(page.brand.logoPath), description: `${what}. ${t.description}` });
}

// HEB-07: the page's fixed words: ?lang=he|en, else the browser's language (English only when it asks for English first);
// the page has no known customer. Hebrew by default.
const messages = (t: ReturnType<typeof customerTexts>) => ({
  "not-found": t.booking.notFound,
  unavailable: t.booking.unavailable,
  "rate-limited": t.common.rateLimited,
  "not-configured": t.booking.notConfigured,
});

/** CAL-10: the public booking page. No sign-in, no cookies; `?from=` is the week shown, `?at=` the picked time. */
export default async function PublicBookingPage({ params, searchParams }: Props) {
  const { token } = await params;
  // WAB-05 follow-up: a listed preview bot gets one line, and nothing of the page is read or counted
  if (await isPreviewBotRequest()) return <BotPreviewPage kind="booking" state={await loadBotPreview("booking", token)} />;
  const query = await searchParams;
  const page = await loadBooking(token, fromParam(query.from));
  const locale = resolveCustomerLocale({ override: query.lang, acceptLanguage: (await headers()).get("accept-language") });
  const tx = customerTexts(locale);
  const b = tx.booking;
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

  if ("noReps" in page) {
    // CAL-15 (owner, 2 December 2026, answer (631) ב): a team page with no rep who can take a meeting now: the business's
    // header, one line and the business phone; no times
    return (
      <BrandScope color={page.brand.color}>
        <LocaleRoot locale={locale}>
          <main className="mx-auto min-h-dvh w-full max-w-xl px-5 py-10 sm:py-16">
            <LanguageSwitch locale={locale} path={publicBookingPath(token)} query={query} />
            <PublicBrandHeader logoUrl={logoPublicUrl(page.brand.logoPath)} business={page.business} title={page.title} locale={locale} />
            <p role="status" className="mt-6 rounded-lg border border-line bg-surface p-4 text-md">
              {b.noReps}
            </p>
            {page.phone ? (
              <p className="mt-3 text-md text-ink-soft">
                {b.callBusiness}{" "}
                <a href={`tel:${page.phone.replace(/[^\d+]/g, "")}`} dir="ltr" className="font-semibold text-accent underline">
                  {page.phone}
                </a>
              </p>
            ) : null}
            <PublicPageFooter builtWith={page.builtWith} className="mt-10" locale={locale} />
          </main>
        </LocaleRoot>
      </BrandScope>
    );
  }

  const logoUrl = logoPublicUrl(page.brand.logoPath);
  const base = publicBookingPath(token);
  const weekHref = (from: string) => `${base}?from=${from}${langParam}`;
  const picked = typeof query.at === "string" && page.slots.includes(query.at) ? query.at : null;
  // CAL-16: a waitlist request for a day of the page's window
  const waitlistDay =
    !picked && page.waitlist && typeof query.waitlist === "string" && /^\d{4}-\d{2}-\d{2}$/.test(query.waitlist) && query.waitlist >= page.today && query.waitlist <= page.lastDay
      ? query.waitlist
      : null;
  const days = slotsByDay(page);
  const prev = page.from > page.today ? (addDays(page.from, -7) < page.today ? page.today : addDays(page.from, -7)) : null;
  const next = addDays(page.from, 7) <= page.lastDay ? addDays(page.from, 7) : null;
  const details = [
    page.meeting.name,
    b.minutes(page.meeting.durationMinutes),
    b.format(page.meeting.format) || null,
    page.meeting.location,
  ].filter(Boolean);

  return (
    // FLD-04 / DSN-17: the business's colour (corrected for contrast) on its own page
    <BrandScope color={page.brand.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-xl px-5 py-10 sm:py-16">
          {/* HEB-07, owner (688) ב: the language switch keeps the week and the picked time */}
          <LanguageSwitch locale={locale} path={base} query={query} />
          <PublicBrandHeader
            logoUrl={logoUrl}
            business={page.business}
            title={page.title}
            subtitle={`${page.business}${page.rep && page.rep !== page.business ? b.withRep(page.rep) : ""}`}
            locale={locale}
          />
          <p className="mt-1 text-md text-ink-soft">{details.join(" · ")}</p>
          {page.branch ? (
            // BRN-02 (546 א): the branch the meeting is at
            <section aria-labelledby="booking-branch" className="mt-3 rounded-lg border border-line bg-surface p-4 text-md">
              <h2 id="booking-branch" className="font-semibold">
                {b.branch(page.branch.name)}
              </h2>
              {page.branch.address ? <p dir={typedDir(locale)} className="mt-1 break-words text-ink-soft">{page.branch.address}</p> : null}
              {hoursLines(page.branch.hours, b.weekdays).length > 0 ? (
                <ul className="mt-2 space-y-0.5 text-sm text-ink-soft" aria-label={b.hours}>
                  {hoursLines(page.branch.hours, b.weekdays).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
          {page.intro ? <p className="mt-3 whitespace-pre-wrap">{page.intro}</p> : null}
          {page.depositAgorot !== null ? (
            // CAL-16: the deposit this page takes
            <p className="mt-3 rounded-md border border-line bg-surface px-3 py-2 text-sm">
              {b.deposit(f.money(page.depositAgorot))} {b.depositNext}
            </p>
          ) : null}
          {page.policy ? <BookingPolicyNote policy={page.policy} texts={b} money={f.money} /> : null}

          {waitlistDay ? (
            <section aria-labelledby="booking-waitlist" className="mt-6 space-y-4">
              <div className="rounded-lg border border-line bg-surface p-4">
                <h2 id="booking-waitlist" className="text-lead font-semibold">
                  {b.waitlistFor(f.longDay(waitlistDay))}
                </h2>
                <Link href={weekHref(page.from)} className="text-sm font-medium text-accent underline underline-offset-4">
                  {b.waitlistOtherDay}
                </Link>
              </div>
              <PublicBookingForm
                token={token}
                business={page.business}
                startsAt=""
                timeZone={page.timeZone}
                questions={page.questions}
                backHref={weekHref(page.from)}
                locale={locale}
                waitlistOn={waitlistDay}
              />
              <LocalePrivacyNotice locale={locale} contact={page.notice ?? { business: page.business || null, email: null, phone: null }} className="text-sm leading-relaxed text-ink-soft" />
            </section>
          ) : picked ? (
            <section aria-labelledby="booking-details" className="mt-6 space-y-4">
              <div className="rounded-lg border border-line bg-surface p-4">
                <h2 id="booking-details" className="text-lead font-semibold">
                  {f.longDay(days.find((d) => d.slots.includes(picked))?.day ?? page.from)}, {zoneTime(new Date(picked), page.timeZone)}
                </h2>
                <Link href={weekHref(page.from)} className="text-sm font-medium text-accent underline underline-offset-4">
                  {b.otherTime}
                </Link>
              </div>
              <PublicBookingForm token={token} business={page.business} startsAt={picked} timeZone={page.timeZone} questions={page.questions} backHref={weekHref(page.from)} locale={locale} />
              {/* LEGAL-2 (4): the privacy notice (section 11) */}
              <>
                <LocalePrivacyNotice locale={locale} contact={page.notice ?? { business: page.business || null, email: null, phone: null }} className="text-sm leading-relaxed text-ink-soft" />
              </>
            </section>
          ) : (
            <section aria-labelledby="booking-times" className="mt-6 space-y-4">
              <h2 id="booking-times" className="text-lead font-semibold">
                {b.chooseTime}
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
                            <Link href={`${weekHref(page.from)}&at=${encodeURIComponent(slot)}`} className={buttonClasses("secondary", "sm", "min-w-20 tabular-nums")}>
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
              {page.waitlist ? (
                // CAL-16: a day of this week to wait for
                <section aria-labelledby="booking-waitlist-days" className="space-y-2 rounded-lg border border-line bg-surface p-4">
                  <h3 id="booking-waitlist-days" className="text-md font-semibold">
                    {b.waitlistTitle}
                  </h3>
                  <p className="text-sm text-ink-soft">{b.waitlistIntro}</p>
                  <ul className="flex flex-wrap gap-2">
                    {days.map(({ day }) => (
                      <li key={day}>
                        <Link href={`${weekHref(page.from)}&waitlist=${day}`} className={buttonClasses("ghost", "sm")}>
                          {f.longDay(day)}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </section>
          )}
          <PublicPageFooter builtWith={page.builtWith} locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}
