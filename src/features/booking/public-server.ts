import "server-only";

import { parseAttribution } from "@/features/intake/attribution";
import { HONEYPOT_FIELD, STARTED_AT_FIELD } from "@/features/intake/fields";
import type { Json } from "@/lib/database.types";
import { clientIp, keyedIpHash as keyedHash } from "@/lib/keyed-ip-hash";
import { RATE_LIMITED_TEXT, rateLimitedJson } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import {
  bookingManageFrom,
  confirmationFrom,
  MANAGE_TOKEN,
  waitlistReplyFrom,
  publicBookingFrom,
  publicBookingNoRepsFrom,
  type BookingManage,
  type PublicBooking,
  type PublicBookingNoReps,
} from "./public";
import { BOOKING_ANSWER_MAX } from "./schema";
import { markNotFound } from "@/lib/public-not-found";
import { serverLog } from "@/lib/log-server";
import { errorCode } from "@/lib/db-read";

// CAL-10: the public booking page, in the approved pattern for secret-link pages (owner, 8 October 2026; hard rule 5):
// the server reads and books only through public.booking_page_public() / public.booking_submit() (security definer,
// service_role only), which check the token and answer only what the page shows. No table is reached directly.

const TOKEN = /^[0-9a-f]{32}$/;

// FXS-11: the sender's IP as a keyed hash (src/lib/keyed-ip-hash.ts); the database scopes it further per booking
const keyedIpHash = (ip: string | null) => keyedHash(ip, "booking");
// a human needs more than this to pick a time and fill in the details
const MIN_FILL_MS = 2000;
export const MAX_BODY_BYTES = 16 * 1024;
// 200 failed attempts within an hour close the page for an hour (app.booking_page_closures)
const CLOSED_SECONDS = 3600;

// PublicBookingNoReps: a team page none of whose reps can take a meeting now (CAL-15, owner 2 December 2026, (631) ב)
export type PublicBookingState = PublicBooking | PublicBookingNoReps | "not-found" | "unavailable" | "rate-limited" | "not-configured";

/**
 * The page and the free times of the week from `from` (or the first week), by its token. `ip` is the visitor's
 * address, kept only as a keyed hash for the view limit (60 per sender in 10 minutes; views never close a page).
 */
export async function getPublicBooking(token: string, from: string | null, ip: string | null): Promise<PublicBookingState> {
  if (!TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("booking_page_public", { p_token: token, p_from: from, p_ip_hash: keyedIpHash(ip) });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`booking_page_public failed: ${errorCode(error)}`);
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    if ((data as { unavailable?: unknown }).unavailable === true) return "unavailable";
    if ((data as { no_reps?: unknown }).no_reps === true) return publicBookingNoRepsFrom(data) ?? "not-found";
    if ((data as { rate_limited?: unknown }).rate_limited === true) return "rate-limited";
  }
  return publicBookingFrom(data) ?? "not-found";
}

const MESSAGES = {
  notFound: "הדף לא נמצא או שאינו פעיל.",
  notConfigured: "קביעת התורים עוד לא הוגדרה במערכת.",
  unavailable: "אי אפשר לקבוע תור כרגע.",
  badRequest: "לא הצלחנו לקרוא את הפרטים שנשלחו.",
  tooLarge: "הפרטים שנשלחו ארוכים מדי.",
  slotTaken: "הזמן הזה כבר לא פנוי. בחרו זמן אחר.",
  // CAL-16: a waitlist request
  waitlistClosed: "רשימת ההמתנה בדף הזה סגורה.",
  waitlistFull: "רשימת ההמתנה בדף הזה מלאה כרגע.",
  waitlistDay: "אי אפשר להצטרף לרשימת ההמתנה ליום הזה. בחרו יום אחר.",
  rateLimited: RATE_LIMITED_TEXT,
  closed: "קביעת התורים בדף הזה סגורה זמנית. נסו שוב בעוד שעה.",
  tooLate: "כבר אי אפשר לבטל או לשנות את הפגישה כאן. לביטול יש להתקשר לעסק.",
  // CAL-12: the customer's confirm, once the meeting started or was cancelled
  confirmClosed: "כבר אי אפשר לאשר את הפגישה הזו: היא התחילה או בוטלה.",
  error: "משהו השתבש. נסו שוב בעוד רגע.",
} as const;

const FIELD_ERRORS: Record<string, { field: string; message: string }> = {
  "booking:full_name": { field: "full_name", message: "יש לכתוב שם." },
  "booking:phone": { field: "phone", message: "יש לכתוב מספר טלפון תקין." },
  "booking:email": { field: "email", message: "כתובת האימייל אינה תקינה." },
  "booking:answer": { field: "answers", message: "יש לענות על השאלות שמסומנות כחובה." },
};

// HEB-07: every refusal also names its key in MESSAGES, so an English page shows its own words for it
type BookingReplyCode = keyof typeof MESSAGES;

export type BookingReply =
  | { ok: true; confirmation: ReturnType<typeof confirmationFrom> }
  | { ok: true; waitlisted: { wantedOn: string } | null }
  | { ok: false; message: string; code?: BookingReplyCode; field?: string; slotTaken?: boolean };

const json = (status: number, reply: BookingReply) => Response.json(reply, { status, headers: { "Cache-Control": "no-store" } });

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null;
}

/** POST /api/forms/booking/<token>: one booking, as JSON (the page's own script posts it). */
export async function handleBooking(request: Request, token: string): Promise<Response> {
  if (!TOKEN.test(token)) return json(404, { ok: false, code: "notFound", message: MESSAGES.notFound });
  const service = createServiceClient();
  if (!service) return json(503, { ok: false, code: "notConfigured", message: MESSAGES.notConfigured });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json(413, { ok: false, code: "tooLarge", message: MESSAGES.tooLarge });
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { ok: false, code: "tooLarge", message: MESSAGES.tooLarge });
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { ok: false, code: "badRequest", message: MESSAGES.badRequest });
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { ok: false, code: "badRequest", message: MESSAGES.badRequest });
  }

  // CAL-16: a waitlist request names a day (YYYY-MM-DD) and no time
  const waitlistOn = typeof body.waitlist_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.waitlist_on) ? body.waitlist_on : null;
  const startsAt = text(body.starts_at, 40);
  if (!waitlistOn && (!startsAt || Number.isNaN(Date.parse(startsAt)))) return json(400, { ok: false, code: "slotTaken", message: MESSAGES.slotTaken, slotTaken: true });
  const startedAt = Number(body[STARTED_AT_FIELD]);
  const isSpam = text(body[HONEYPOT_FIELD], 200) !== null || (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < MIN_FILL_MS);
  const answersIn = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : {};
  const answers = Object.fromEntries(
    Object.entries(answersIn)
      .slice(0, 20)
      .map(([key, value]) => [key.slice(0, 40), text(value, BOOKING_ANSWER_MAX)])
      .filter((entry): entry is [string, string] => entry[1] !== null),
  );
  const payload = {
    full_name: text(body.full_name, 200),
    phone: text(body.phone, 40),
    email: text(body.email, 254),
    answers,
    // CAP-02: the visit's campaign keys; the database keeps them on a new lead only
    attribution: parseAttribution(body),
    ...(waitlistOn ? { waitlist_on: waitlistOn } : {}),
  };

  const { data, error } = await service.rpc("booking_submit", {
    p_token: token,
    // a waitlist request has no time (the generated types say string; the function takes null)
    p_starts_at: (waitlistOn ? null : new Date(startsAt as string).toISOString()) as string,
    p_payload: payload as unknown as Json,
    p_ip_hash: keyedIpHash(clientIp(request.headers)),
    p_user_agent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
    p_is_spam: isSpam,
  });
  if (error) {
    if (error.code === "P0002") return json(404, { ok: false, code: "notFound", message: MESSAGES.notFound });
    if (error.hint === "rate_limited") return rateLimitedJson({ ok: false, code: "rateLimited", message: MESSAGES.rateLimited });
    // 200 failed attempts within an hour close the page for an hour (owner, 15 October 2026)
    if (error.hint === "booking:closed") return rateLimitedJson({ ok: false, code: "closed", message: MESSAGES.closed }, { retryAfterSeconds: CLOSED_SECONDS });
    if (error.hint === "booking:unavailable") return json(403, { ok: false, code: "unavailable", message: MESSAGES.unavailable });
    const fieldError = error.hint ? FIELD_ERRORS[error.hint] : undefined;
    if (fieldError) return json(400, { ok: false, message: fieldError.message, field: fieldError.field });
    await serverLog("error", "booking.submit_failed", { code: error.code, error: error.message });
    return json(500, { ok: false, code: "error", message: MESSAGES.error });
  }
  // a time taken meanwhile, or one the page never offered, is answered (not raised) so the attempt stays counted
  const status = data && typeof data === "object" && !Array.isArray(data) ? (data as { status?: unknown }).status : null;
  if (waitlistOn) {
    if (status === "waitlist_closed") return json(409, { ok: false, code: "waitlistClosed", message: MESSAGES.waitlistClosed });
    if (status === "waitlist_full") return json(409, { ok: false, code: "waitlistFull", message: MESSAGES.waitlistFull });
    if (status === "invalid_time") return json(409, { ok: false, code: "waitlistDay", message: MESSAGES.waitlistDay });
    // spam is answered like a request, with nothing in it
    return json(200, { ok: true, waitlisted: waitlistReplyFrom(data) });
  }
  if (status === "slot_taken" || status === "invalid_time") {
    return json(409, { ok: false, code: "slotTaken", message: MESSAGES.slotTaken, slotTaken: true });
  }
  // spam is answered like a booking, with nothing in it
  return json(200, { ok: true, confirmation: confirmationFrom(data) });
}

// ----------------------------------------------------------------------------
// CAL-10b: the customer's personal link (cancel or change), in the same pattern: public.booking_manage_public(),
// booking_manage_cancel() and booking_manage_change(), each service_role only and checking the token itself. CAL-12
// (owner (177) ב): booking_manage_confirm(), the customer's "confirm", in the same route.
// ----------------------------------------------------------------------------

export type BookingManageState = BookingManage | "not-found" | "unavailable" | "rate-limited" | "not-configured";

/** The personal page of a link: the meeting, what may be done, and a week of times when it may be moved. */
export async function getBookingManage(token: string, from: string | null, ip: string | null): Promise<BookingManageState> {
  if (!MANAGE_TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("booking_manage_public", { p_token: token, p_from: from, p_ip_hash: keyedIpHash(ip) });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`booking_manage_public failed: ${errorCode(error)}`);
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    if ((data as { unavailable?: unknown }).unavailable === true) return "unavailable";
    if ((data as { rate_limited?: unknown }).rate_limited === true) return "rate-limited";
  }
  // OPS-02 review: a malformed answer is an error, never "not found" (which would count as a miss of the shared sender limit)
  const shaped = bookingManageFrom(data);
  if (!shaped) throw new Error("booking_manage_public answered an unexpected shape");
  return shaped;
}

export type BookingManageReply =
  | { ok: true; cancelled: true }
  | { ok: true; confirmed: true }
  | { ok: true; confirmation: ReturnType<typeof confirmationFrom> }
  | { ok: false; message: string; code?: BookingReplyCode; slotTaken?: boolean; tooLate?: boolean };

const manageJson = (status: number, reply: BookingManageReply) => Response.json(reply, { status, headers: { "Cache-Control": "no-store" } });

/**
 * POST /api/forms/booking/manage/<token>: {"action": "cancel"}, {"action": "confirm"} (CAL-12, owner (177) ב:
 * public.booking_manage_confirm) or {"action": "change", "starts_at": "…"}.
 */
export async function handleBookingManage(request: Request, token: string): Promise<Response> {
  if (!MANAGE_TOKEN.test(token)) return markNotFound(manageJson(404, { ok: false, code: "notFound", message: MESSAGES.notFound }));
  const service = createServiceClient();
  if (!service) return manageJson(503, { ok: false, code: "notConfigured", message: MESSAGES.notConfigured });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return manageJson(413, { ok: false, code: "tooLarge", message: MESSAGES.tooLarge });
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return manageJson(413, { ok: false, code: "tooLarge", message: MESSAGES.tooLarge });
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return manageJson(400, { ok: false, code: "badRequest", message: MESSAGES.badRequest });
    body = parsed as Record<string, unknown>;
  } catch {
    return manageJson(400, { ok: false, code: "badRequest", message: MESSAGES.badRequest });
  }
  const ipHash = keyedIpHash(clientIp(request.headers));
  let result;
  if (body.action === "cancel") {
    result = await service.rpc("booking_manage_cancel", { p_token: token, p_ip_hash: ipHash });
  } else if (body.action === "confirm") {
    result = await service.rpc("booking_manage_confirm", { p_token: token, p_ip_hash: ipHash });
  } else if (body.action === "change") {
    const startsAt = text(body.starts_at, 40);
    if (!startsAt || Number.isNaN(Date.parse(startsAt))) return manageJson(400, { ok: false, code: "slotTaken", message: MESSAGES.slotTaken, slotTaken: true });
    result = await service.rpc("booking_manage_change", { p_token: token, p_starts_at: new Date(startsAt).toISOString(), p_ip_hash: ipHash });
  } else {
    return manageJson(400, { ok: false, code: "badRequest", message: MESSAGES.badRequest });
  }
  const { data, error } = result;
  if (error) {
    if (error.code === "P0002") return markNotFound(manageJson(404, { ok: false, code: "notFound", message: MESSAGES.notFound }));
    if (error.hint === "rate_limited") return rateLimitedJson({ ok: false, code: "rateLimited", message: MESSAGES.rateLimited });
    if (error.hint === "booking:closed") return rateLimitedJson({ ok: false, code: "closed", message: MESSAGES.closed }, { retryAfterSeconds: CLOSED_SECONDS });
    if (error.hint === "booking:too_late") return manageJson(409, { ok: false, code: "tooLate", message: MESSAGES.tooLate, tooLate: true });
    if (error.hint === "booking:confirm_closed") return manageJson(409, { ok: false, code: "confirmClosed", message: MESSAGES.confirmClosed });
    if (error.hint === "booking:unavailable") return manageJson(403, { ok: false, code: "unavailable", message: MESSAGES.unavailable });
    await serverLog("error", "booking.manage_failed", { code: error.code, error: error.message });
    return manageJson(500, { ok: false, code: "error", message: MESSAGES.error });
  }
  const status = data && typeof data === "object" && !Array.isArray(data) ? (data as { status?: unknown }).status : null;
  if (status === "cancelled") return manageJson(200, { ok: true, cancelled: true });
  if (status === "confirmed") return manageJson(200, { ok: true, confirmed: true });
  if (status === "slot_taken" || status === "invalid_time") return manageJson(409, { ok: false, code: "slotTaken", message: MESSAGES.slotTaken, slotTaken: true });
  const confirmation = confirmationFrom(data);
  if (!confirmation) {
    await serverLog("error", "booking.manage_change_no_booking");
    return manageJson(500, { ok: false, code: "error", message: MESSAGES.error });
  }
  return manageJson(200, { ok: true, confirmation });
}
