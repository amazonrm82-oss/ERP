// CAL-10: the public booking page's data, parsed from public.booking_page_public() / booking_submit(). Pure (unit-tested).

import { answeredLocale, type CustomerLocale } from "@/features/customer-locale/locale";
import { readWorkingHours, type WorkingHours } from "@/features/profile/working-hours";
import { isHexColor } from "@/features/branding/color";
import { isLogoPath } from "@/features/branding/logo";
import { builtWithVisible } from "@/features/built-with/visibility";
import { buildIcs } from "@/features/calendar-feed/ics";
import { noticeContactFrom, type PublicNoticeContact } from "@/features/privacy-center/wordings";
import type { BookingQuestion } from "@/lib/database.types";

import { readQuestions } from "./schema";

export type PublicBooking = {
  title: string;
  intro: string | null;
  business: string;
  rep: string;
  brand: { logoPath: string | null; color: string | null };
  builtWith: boolean;
  timeZone: string;
  meeting: { name: string; durationMinutes: number; format: string; location: string | null };
  questions: BookingQuestion[];
  // local dates (YYYY-MM-DD) in the business's zone
  today: string;
  lastDay: string;
  from: string;
  // the free starts of the week from `from`, as ISO instants
  slots: string[];
  // LEGAL-2 (4): the business's name and contact for the privacy notice under the booking form (null before the migration)
  notice: PublicNoticeContact | null;
  // BRN-02 (546 א): the page's branch (name, address, weekly hours); null without one
  branch: { name: string; address: string | null; hours: WorkingHours | null } | null;
  // CAL-16: the page takes waitlist requests; the deposit a booking takes now (agorot with VAT), else null
  waitlist: boolean;
  depositAgorot: number | null;
  // PKG-04: the business's cancellation policy in force, else null
  policy: BookingPolicy | null;
};

/** PKG-04: the cancellation policy shown to the customer */
export type BookingPolicy = { lateHours: number; lateCancel: "none" | "use_entry" | "fee"; noShow: "none" | "use_entry" | "fee"; feeAgorot: number | null };

const POLICY_ACTION = new Set(["none", "use_entry", "fee"]);

/** PKG-04: the policy object of booking_page_public / booking_manage_public, else null. */
export function bookingPolicyFrom(value: unknown): BookingPolicy | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const hours = v.late_hours;
  if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > 168) return null;
  if (typeof v.late_cancel !== "string" || !POLICY_ACTION.has(v.late_cancel)) return null;
  if (typeof v.no_show !== "string" || !POLICY_ACTION.has(v.no_show)) return null;
  const fee = isWholeAgorot(v.fee_agorot) ? v.fee_agorot : null;
  const lateCancel = v.late_cancel as BookingPolicy["lateCancel"];
  const noShow = v.no_show as BookingPolicy["noShow"];
  // a fee action without a fee is never shown
  if ((lateCancel === "fee" || noShow === "fee") && fee === null) return null;
  if (lateCancel === "none" && noShow === "none") return null;
  return { lateHours: hours, lateCancel, noShow, feeAgorot: fee };
}

/** CAL-16: a booking's deposit as booking_submit answers it */
export type BookingDeposit = { amountAgorot: number; state: "pending" | "not_made" };

/** CAL-16: the deposit on the personal page */
export type ManageDeposit = { amountAgorot: number; state: "paid" | "pending" | "preparing" | "closed"; payUrl: string | null };

export type BookingConfirmation = {
  startsAt: string;
  endsAt: string;
  timeZone: string;
  meeting: { name: string; format: string; location: string | null };
  rep: string;
  // CAL-10b: the personal link's token (64 hex), answered once; null when none came back
  manageToken: string | null;
  // CAL-16: the deposit, when the page takes one
  deposit: BookingDeposit | null;
};

/** CAL-10b: the customer's personal page, from booking_manage_public(). */
export type BookingManage = {
  // HEB-07: the customer's language (the meeting's contact or lead), when the page function answered one
  locale?: CustomerLocale;
  status: "planned" | "cancelled" | "past";
  startsAt: string;
  endsAt: string;
  timeZone: string;
  meeting: { name: string; format: string; location: string | null };
  rep: string;
  business: string;
  brand: { logoPath: string | null; color: string | null };
  builtWith: boolean;
  noticeHours: number;
  canCancel: boolean;
  // too late to do it online: the business's phone, when set
  callPhone: string | null;
  // a change is possible: a week of free times (local dates in the business's zone)
  change: { today: string; lastDay: string; from: string; slots: string[] } | null;
  // CAL-16: the meeting's deposit, when it has one
  deposit: ManageDeposit | null;
  // PKG-04: the cancellation policy in force, and whether a cancel now would be late
  policy: BookingPolicy | null;
  policyLateNow: boolean;
};

export const MANAGE_TOKEN = /^[0-9a-f]{64}$/;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value : null);

/** The reply of booking_page_public() as the page's data; null when it is not one. */
export function publicBookingFrom(data: unknown): PublicBooking | null {
  if (!isObject(data) || !isObject(data.meeting)) return null;
  const meeting = data.meeting;
  const brand = isObject(data.brand) ? data.brand : {};
  const dates = [data.today, data.last_day, data.from];
  if (!dates.every((d) => typeof d === "string" && DATE.test(d))) return null;
  const title = text(data.title);
  const timeZone = text(data.time_zone);
  if (!title || !timeZone) return null;
  return {
    title,
    intro: text(data.intro),
    business: text(data.business) ?? "",
    rep: text(data.rep) ?? "",
    brand: { logoPath: isLogoPath(brand.logo) ? brand.logo : null, color: isHexColor(brand.color) ? brand.color : null },
    builtWith: builtWithVisible(data.built_with),
    timeZone,
    meeting: {
      name: text(meeting.name) ?? "",
      durationMinutes: typeof meeting.duration_minutes === "number" ? meeting.duration_minutes : 0,
      format: text(meeting.format) ?? "in_person",
      location: text(meeting.location),
    },
    questions: readQuestions(data.questions),
    today: data.today as string,
    lastDay: data.last_day as string,
    from: data.from as string,
    slots: Array.isArray(data.slots) ? data.slots.filter((s): s is string => typeof s === "string" && !Number.isNaN(Date.parse(s))) : [],
    notice: noticeContactFrom(data.notice),
    branch: branchFrom(data.branch),
    waitlist: data.waitlist === true,
    depositAgorot: isWholeAgorot(data.deposit_agorot) ? data.deposit_agorot : null,
    policy: bookingPolicyFrom(data.policy),
  };
}

const isWholeAgorot = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** CAL-16: the deposit part of booking_submit's answer; null when none or malformed. */
export function bookingDepositFrom(value: unknown): BookingDeposit | null {
  if (!isObject(value)) return null;
  const amount = typeof value.amount_agorot === "string" ? Number(value.amount_agorot) : value.amount_agorot;
  if (!isWholeAgorot(amount)) return null;
  if (value.state !== "pending" && value.state !== "not_made") return null;
  return { amountAgorot: amount, state: value.state };
}

/** CAL-16: the deposit part of booking_manage_public's answer; only an https page is offered. */
export function manageDepositFrom(value: unknown): ManageDeposit | null {
  if (!isObject(value)) return null;
  const amount = typeof value.amount_agorot === "string" ? Number(value.amount_agorot) : value.amount_agorot;
  if (!isWholeAgorot(amount)) return null;
  const state = value.state === "paid" || value.state === "pending" || value.state === "preparing" || value.state === "closed" ? value.state : null;
  if (!state) return null;
  const payUrl = state === "pending" && typeof value.pay_url === "string" && /^https:\/\/\S+$/.test(value.pay_url) ? value.pay_url : null;
  return { amountAgorot: amount, state, payUrl };
}

/** CAL-16: the reply of booking_submit() to a waitlist request; null when it is not one. */
export function waitlistReplyFrom(data: unknown): { wantedOn: string } | null {
  if (!isObject(data) || data.status !== "waitlisted" || typeof data.wanted_on !== "string" || !DATE.test(data.wanted_on)) return null;
  return { wantedOn: data.wanted_on };
}

/** BRN-02 (546 א): the page's branch as booking_page_public() answers it; null for none or a malformed one. */
function branchFrom(value: unknown): PublicBooking["branch"] {
  if (!isObject(value)) return null;
  const name = text(value.name);
  if (!name) return null;
  return { name, address: text(value.address), hours: readWorkingHours(value.working_hours) };
}

/** The reply of booking_submit() for a booking that was made; null otherwise. */
export function confirmationFrom(data: unknown): BookingConfirmation | null {
  if (!isObject(data) || data.status !== "booked" || !isObject(data.meeting)) return null;
  const startsAt = text(data.starts_at);
  const endsAt = text(data.ends_at);
  const timeZone = text(data.time_zone);
  if (!startsAt || !endsAt || !timeZone) return null;
  return {
    startsAt,
    endsAt,
    timeZone,
    meeting: { name: text(data.meeting.name) ?? "", format: text(data.meeting.format) ?? "in_person", location: text(data.meeting.location) },
    rep: text(data.rep) ?? "",
    manageToken: typeof data.manage_token === "string" && MANAGE_TOKEN.test(data.manage_token) ? data.manage_token : null,
    deposit: bookingDepositFrom(data.deposit),
  };
}

const isInstant = (s: unknown): s is string => typeof s === "string" && !Number.isNaN(Date.parse(s));

/** The reply of booking_manage_public() as the page's data; null when it is not one. */
export function bookingManageFrom(data: unknown): BookingManage | null {
  if (!isObject(data) || !isObject(data.meeting)) return null;
  const status = data.status === "planned" || data.status === "cancelled" || data.status === "past" ? data.status : null;
  const timeZone = text(data.time_zone);
  if (!status || !timeZone || !isInstant(data.starts_at) || !isInstant(data.ends_at)) return null;
  const brand = isObject(data.brand) ? data.brand : {};
  const change = isObject(data.change) ? data.change : null;
  const changeDates = change ? [change.today, change.last_day, change.from] : [];
  return {
    ...answeredLocale(data),
    status,
    startsAt: data.starts_at,
    endsAt: data.ends_at,
    timeZone,
    meeting: { name: text(data.meeting.name) ?? "", format: text(data.meeting.format) ?? "in_person", location: text(data.meeting.location) },
    rep: text(data.rep) ?? "",
    business: text(data.business) ?? "",
    brand: { logoPath: isLogoPath(brand.logo) ? brand.logo : null, color: isHexColor(brand.color) ? brand.color : null },
    builtWith: builtWithVisible(data.built_with),
    noticeHours: typeof data.notice_hours === "number" ? data.notice_hours : 24,
    canCancel: data.can_cancel === true,
    callPhone: text(data.call_phone),
    change:
      change && changeDates.every((d) => typeof d === "string" && DATE.test(d))
        ? {
            today: change.today as string,
            lastDay: change.last_day as string,
            from: change.from as string,
            slots: Array.isArray(change.slots) ? change.slots.filter(isInstant) : [],
          }
        : null,
    deposit: manageDepositFrom(data.deposit),
    policy: bookingPolicyFrom(data.policy),
    policyLateNow: data.policy_late_now === true,
  };
}

/** YYYY-MM-DD + n days (calendar arithmetic, no time zone involved). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The local date of an instant in a zone (YYYY-MM-DD). */
export function localDate(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** The free starts grouped by local day, for the 7 days from `from` (days without a free time included, empty). */
export function slotsByDay(page: Pick<PublicBooking, "from" | "lastDay" | "slots" | "timeZone">): Array<{ day: string; slots: string[] }> {
  const days: Array<{ day: string; slots: string[] }> = [];
  for (let n = 0; n < 7; n++) {
    const day = addDays(page.from, n);
    if (day > page.lastDay) break;
    days.push({ day, slots: page.slots.filter((s) => localDate(s, page.timeZone) === day) });
  }
  return days;
}

/** A requested week start (`?from=`): a valid date, else none. */
export function fromParam(value: string | string[] | undefined): string | null {
  return typeof value === "string" && DATE.test(value) ? value : null;
}

/**
 * The "add to calendar" file of a booking (owner, 15 October 2026): only what booking_submit answered, plus the
 * business name the page already shows. `uid` is made once per confirmation in the browser (the meeting's id is
 * never sent to the public page).
 */
export function bookingIcs(confirmation: BookingConfirmation, business: string, uid: string, now: Date = new Date()): string {
  const title = [`${confirmation.meeting.name}${confirmation.rep ? ` עם ${confirmation.rep}` : ""}`, business.trim()].filter(Boolean).join(" · ");
  return buildIcs({
    timeZone: confirmation.timeZone,
    now,
    events: [
      {
        id: `booking-${uid}`,
        title,
        startsAt: confirmation.startsAt,
        endsAt: confirmation.endsAt,
        location: confirmation.meeting.location,
        videoUrl: null,
        status: "planned",
        updatedAt: null,
      },
    ],
  });
}

/** CAL-12: has the meeting started (the customer's confirm is offered only before it)? */
export function meetingStarted(startsAt: string, now: number = Date.now()): boolean {
  return Date.parse(startsAt) <= now;
}

/**
 * CAL-15 (owner, 2 December 2026, answer (631) ב): a team page none of whose reps can take a meeting now. The business's
 * display name, logo and colour, the page's title and the business phone; no times, no rep, no ids.
 */
export type PublicBookingNoReps = {
  noReps: true;
  title: string;
  business: string;
  brand: { logoPath: string | null; color: string | null };
  builtWith: boolean;
  phone: string | null;
};

export function publicBookingNoRepsFrom(data: unknown): PublicBookingNoReps | null {
  if (!isObject(data) || data.no_reps !== true) return null;
  const title = text(data.title);
  if (!title) return null;
  const brand = isObject(data.brand) ? data.brand : {};
  return {
    noReps: true,
    title,
    business: text(data.business) ?? "",
    brand: { logoPath: isLogoPath(brand.logo) ? brand.logo : null, color: isHexColor(brand.color) ? brand.color : null },
    builtWith: builtWithVisible(data.built_with),
    phone: text(data.phone),
  };
}
