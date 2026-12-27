"use server";

import { branchFromForm } from "@/features/branches/model";
import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import type { BookingPageInsert, Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { bookingPagesPath } from "./paths";
import {
  BOOKING_FIELD_NAMES,
  bookingPageSchema,
  DEPOSIT_CANCEL_HOURS_MAX,
  DEPOSIT_CANCEL_HOURS_MIN,
  depositAgorotFrom,
  depositCancelHoursFrom,
  questionsFromForm,
} from "./schema";

// CAL-10: each person manages their own booking pages, owners and admins all of them (RLS decides; 0 rows / 42501).
// CAL-15: a team page is managed by owners, admins and the team's manager.

/** A new question id: short, unique enough within one page, and fixed once saved. */
function newQuestionId(): string {
  return `q${randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

/** The form's fields as a row; the rep is the user unless an admin picked someone. */
function parsePage(formData: FormData, userId: string) {
  const parsed = bookingPageSchema.safeParse(pick(formData, BOOKING_FIELD_NAMES));
  if (!parsed.success) {
    return { ok: false as const, state: invalid(parsed.error, formData) };
  }
  const questions = questionsFromForm(formData, newQuestionId);
  if (!questions.ok) {
    return { ok: false as const, state: fail(questions.message, { values: formValues(formData) }) };
  }
  // BRN-02: the page's branch (only when the form has the field)
  const branch = branchFromForm(formData);
  if (!branch.ok) {
    return { ok: false as const, state: fail(branch.message, { fieldErrors: { branch_id: branch.message }, values: formValues(formData) }) };
  }
  const { user_id, team_id, ...rest } = parsed.data;
  // CAL-15: a team page has no rep of its own
  const owner = team_id ? { user_id: null, team_id } : { user_id: user_id ?? userId, team_id: null };
  // CAL-16: the waitlist and the deposit, only when the form showed them (the database judges the plan keys)
  const extras: Partial<Pick<BookingPageInsert, "waitlist_enabled" | "deposit_agorot" | "deposit_cancel_hours">> = {};
  if (formData.has("waitlist_shown")) extras.waitlist_enabled = formData.get("waitlist_enabled") === "on";
  if (formData.has("deposit_shown")) {
    const deposit = depositAgorotFrom(formData.get("deposit"));
    if (deposit === undefined) {
      const message = "יש לכתוב סכום מקדמה בין 1 ל-100,000 ש\"ח, או להשאיר ריק.";
      return { ok: false as const, state: fail(message, { fieldErrors: { deposit: message }, values: formValues(formData) }) };
    }
    extras.deposit_agorot = deposit;
    // owner (960) ב: hours until an unpaid deposit cancels the booking (1..168; the database checks too)
    const hours = depositCancelHoursFrom(formData.get("deposit_cancel_hours"));
    if (hours === undefined) {
      const message = `יש לכתוב מספר שעות בין ${DEPOSIT_CANCEL_HOURS_MIN} ל-${DEPOSIT_CANCEL_HOURS_MAX}.`;
      return { ok: false as const, state: fail(message, { fieldErrors: { deposit_cancel_hours: message }, values: formValues(formData) }) };
    }
    extras.deposit_cancel_hours = hours;
  }
  const row: Omit<BookingPageInsert, "organization_id"> = { ...rest, ...branch.patch, ...owner, ...extras, questions: questions.questions as unknown as Json };
  return { ok: true as const, row };
}

export async function addBookingPageAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) {
    return context;
  }
  const parsed = parsePage(formData, context.user.id);
  if (!parsed.ok) {
    return parsed.state;
  }
  const { error } = await context.supabase.from("booking_pages").insert({ organization_id: orgId, ...parsed.row });
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו ליצור את הדף. נסו שוב."), { values: formValues(formData) });
  }
  revalidatePath(bookingPagesPath(orgId));
  return { ok: true, message: "הדף נוצר." };
}

export async function updateBookingPageAction(orgId: string, pageId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, pageId);
  if (!context.ok) {
    return context;
  }
  const parsed = parsePage(formData, context.user.id);
  if (!parsed.ok) {
    return parsed.state;
  }
  // the rep changes only when the form had the field (an admin's form)
  const row: Partial<Omit<BookingPageInsert, "organization_id">> = { ...parsed.row };
  if (!formData.has("user_id")) delete row.user_id;
  // a page never changes kind (team_id is written on insert only)
  delete row.team_id;
  const { data, error } = await context.supabase.from("booking_pages").update(row).eq("organization_id", orgId).eq("id", pageId).select("id");
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(bookingPagesPath(orgId));
  return { ok: true, message: "הדף נשמר." };
}

/** Meetings already booked through the page stay; only the page and its link go. */
export async function deleteBookingPageAction(orgId: string, pageId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, pageId);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase.from("booking_pages").delete().eq("organization_id", orgId).eq("id", pageId).select("id");
  if (error) {
    return fail(dbErrorMessage(error));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(bookingPagesPath(orgId));
  return ok();
}

/**
 * CAL-16: the page's managers close a waitlist entry: a time was booked for the person, or they no longer wait.
 * RLS decides who (booking_waitlist_entries_update: the page's managers); 0 rows = gone or not permitted.
 */
export async function closeWaitlistEntryAction(orgId: string, entryId: string, status: "booked" | "removed"): Promise<ActionResult> {
  const context = await actionContext(orgId, entryId);
  if (!context.ok) {
    return context;
  }
  if (status !== "booked" && status !== "removed") {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  const { data, error } = await context.supabase
    .from("booking_waitlist_entries")
    .update({ status })
    .eq("organization_id", orgId)
    .eq("id", entryId)
    .eq("status", "waiting")
    .select("id");
  if (error) {
    return fail(dbErrorMessage(error));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(bookingPagesPath(orgId));
  return ok();
}

/**
 * CAL-15 (owner (614) ב): a manager takes themselves out of team booking pages in this business, or back in. Only for
 * oneself and only while one's role is manager (RLS on booking_team_optouts decides; 42501 otherwise).
 */
export async function setTeamBookingOptOutAction(orgId: string, optOut: boolean): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) {
    return context;
  }
  if (optOut) {
    const { error } = await context.supabase.from("booking_team_optouts").insert({ organization_id: orgId, user_id: context.user.id });
    // already out: the unique key answers 23505, which is the state asked for
    if (error && error.code !== "23505") {
      return fail(dbErrorMessage(error));
    }
  } else {
    const { error } = await context.supabase.from("booking_team_optouts").delete().eq("organization_id", orgId).eq("user_id", context.user.id);
    if (error) {
      return fail(dbErrorMessage(error));
    }
  }
  revalidatePath(bookingPagesPath(orgId));
  return ok();
}
