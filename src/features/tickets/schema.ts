import { z } from "zod";

import { optionalId, optionalText, requiredText } from "@/lib/validation";

import { TICKET_CHANNELS, TICKET_PRIORITIES, TICKET_STATUSES } from "./model";

// TKT-01: a ticket as its form sends it. The database keeps the same rules (subject 1..200, description up to 10,000,
// the closed lists) and judges the owner, the category and the customer itself.

export const TICKET_FIELDS = ["subject", "description", "channel", "priority", "status", "category_id", "owner_id", "team_id", "contact_id", "company_id"] as const;

const choice = <T extends readonly [string, ...string[]]>(values: T, fallback: T[number]) =>
  z.preprocess((value) => (typeof value === "string" && value !== "" ? value : fallback), z.enum(values, { error: "יש לבחור מהרשימה." }));

export const ticketSchema = z.object({
  subject: requiredText(200, "יש לכתוב נושא לפנייה.", "הנושא ארוך מדי (עד 200 תווים)."),
  description: optionalText(10000, "התיאור ארוך מדי (עד 10,000 תווים)."),
  channel: choice(TICKET_CHANNELS, "phone"),
  priority: choice(TICKET_PRIORITIES, "normal"),
  status: choice(TICKET_STATUSES, "new"),
  category_id: optionalId,
  owner_id: optionalId,
  team_id: optionalId,
  contact_id: optionalId,
  company_id: optionalId,
});

export type TicketValues = z.infer<typeof ticketSchema>;

/** Owner (938) ב: a reply logged on a ticket (the database keeps the same rules: the closed channels, a note up to 5,000). */
export const ticketReplySchema = z.object({
  channel: choice(TICKET_CHANNELS, "phone"),
  body: optionalText(5000, "ההערה ארוכה מדי (עד 5,000 תווים)."),
});

export const ticketCategorySchema = z.object({
  name: requiredText(60, "יש לתת שם לקטגוריה.", "השם ארוך מדי (עד 60 תווים)."),
});

export const cannedReplySchema = z.object({
  name: requiredText(80, "יש לתת שם לתגובה.", "השם ארוך מדי (עד 80 תווים)."),
  body: requiredText(2000, "יש לכתוב את נוסח התגובה.", "הנוסח ארוך מדי (עד 2,000 תווים)."),
});

/** TKT-03: a priority's targets in working HOURS on the form (stored as minutes); empty = no target. */
export const ticketTargetSchema = z.object({
  response_hours: z.preprocess(
    (value) => (typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : null),
    z.number({ error: "יש להזין מספר." }).min(0.1, "לפחות 0.1 שעה.").max(720, "עד 720 שעות.").nullable(),
  ),
  resolve_hours: z.preprocess(
    (value) => (typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : null),
    z.number({ error: "יש להזין מספר." }).min(0.25, "לפחות רבע שעה.").max(8760, "עד 8,760 שעות.").nullable(),
  ),
});

/** Hours on the form to the stored working minutes (the database allows 5..43200 and 15..525600). */
export function hoursToMinutes(hours: number | null, min: number): number | null {
  return hours === null ? null : Math.max(min, Math.round(hours * 60));
}

