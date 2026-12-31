import { z } from "zod";

import { DOCUMENT_TYPE_LABELS } from "@/features/documents/schema";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/features/orders/schema";
import { sendablePayUrl } from "@/features/payment-links/share";
import { TICKET_CHANNEL_LABELS, TICKET_STATUS_LABELS, type TicketChannel, type TicketStatus } from "@/features/tickets/model";

// PTL-02..PTL-04 (owner (904) ב): the customer's portal page, from public.portal_public(token, ip_hash) (service_role only).
// The answer holds no ids: the business's display name and brand, the customer's name, and per section (null while the
// business lacks that section's plan key) the newest 50 items with public fields only. A quote or document item
// carries an opaque `ref` that opens it only through this portal (GET /f/portal/<token>/go/<ref>). Owner (955) ב: accepted
// quotes and orders too, read-only (an order with a ref only where the portal may open its one link). Owner (1012) ב: the
// customer's projects that have a live status link, read-only, with the status page's fields. Owner (1027) א: the customer's
// balance (the statement page's totals: open, past due and credit) and support tickets (subject, status, opened and closed days,
// and the day and channel of each reply given; never an internal note, the handler or an id).

/** The customer's link: 64 base64url characters (only its SHA-256 is kept). */
export const PORTAL_LINK_TOKEN = /^[A-Za-z0-9_-]{64}$/;
/** An item's reference on one portal link. */
export const PORTAL_ITEM_REF = /^[0-9a-f]{32}$/;

export const publicPortalPath = (token: string) => `/f/portal/${token}`;
export const portalOpenPath = (token: string, ref: string) => `/f/portal/${token}/go/${ref}`;

/** The item pages an opened item may lead to, and nothing else (the database answers the path). */
export const PORTAL_ITEM_PATH = /^\/f\/(quote|doc|order)\/[A-Za-z0-9_-]{64}$/;

const money = z.coerce.number().int();
const text = z.string().nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ref = z.string().regex(PORTAL_ITEM_REF);
const more = z.coerce.number().int().min(0);

const section = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item), more }).nullable();

const answerSchema = z.object({
  business: z.object({ name: z.string() }),
  brand: z.object({ logo: text, color: text }),
  customer: z.object({ name: text }),
  currency: z.literal("ILS"),
  quotes: section(z.object({ number: text, title: text, total_agorot: money, valid_until: day.nullable(), ref })),
  documents: section(z.object({ type: z.string(), number: text, doc_date: day, amount_agorot: money, ref })),
  payment_links: section(z.object({ title: text, amount_agorot: money, expires_on: day.nullable(), url: z.string() })),
  // owner (955) ב: read-only; optional so the page keeps working against a database without them
  accepted_quotes: section(z.object({ number: text, title: text, total_agorot: money, accepted_on: day.nullable(), ref })).optional(),
  // an order carries a ref only where the portal may open it (else the customer uses the link the business sent)
  orders: section(z.object({ number: text, status: z.string(), total_agorot: money, order_date: day, ref: ref.optional() })).optional(),
  // owner (1012) ב: the customer's projects with a live status link, the status page's public fields only; optional so the page
  // keeps working against a database without them
  projects: section(
    z.object({
      name: z.string(),
      stage: text,
      stage_done: z.boolean(),
      tasks_total: z.coerce.number().int().min(0),
      tasks_done: z.coerce.number().int().min(0),
      start_date: day.nullable(),
      due_date: day.nullable(),
      completed_on: day.nullable(),
      note: text,
      note_on: day.nullable(),
    }),
  ).optional(),
  // owner (1027) א: optional so the page keeps working against a database without them
  tickets: section(
    z.object({
      subject: z.string(),
      status: z.string(),
      opened_on: day,
      closed_on: day.nullable(),
      replies_count: z.coerce.number().int().min(0),
      replies: z.array(z.object({ on: day, channel: z.string() })),
    }),
  ).optional(),
  balance: z
    .object({ open_agorot: money, overdue_agorot: money, credit_agorot: money })
    .nullable()
    .optional(),
  // TKT-02 portal tickets: the form "פנייה חדשה" shows only while a ticket can be opened (the key and a writable business);
  // optional so the page keeps working against a database without it
  ticket_form: z.boolean().optional(),
  built_with: z.boolean(),
});

export type PortalQuote = { number: string | null; title: string | null; totalAgorot: number; validUntil: string | null; ref: string };
export type PortalDocument = { typeLabel: string; number: string | null; docDate: string; amountAgorot: number; ref: string };
export type PortalPayment = { title: string | null; amountAgorot: number; expiresOn: string | null; url: string };
export type PortalAcceptedQuote = { number: string | null; title: string | null; totalAgorot: number; acceptedOn: string | null; ref: string };
export type PortalOrder = { number: string | null; statusLabel: string; totalAgorot: number; orderDate: string; ref: string | null };
export type PortalProject = {
  name: string;
  stage: string | null;
  stageDone: boolean;
  tasksTotal: number;
  tasksDone: number;
  startDate: string | null;
  dueDate: string | null;
  completedOn: string | null;
  note: string | null;
  noteOn: string | null;
};
export type PortalTicket = {
  subject: string;
  statusLabel: string;
  openedOn: string;
  closedOn: string | null;
  repliesCount: number;
  replies: { on: string; channelLabel: string }[];
};
export type PortalBalance = { openAgorot: number; overdueAgorot: number; creditAgorot: number };
type Section<T> = { items: T[]; more: number } | null;

export type PublicPortal = {
  businessName: string;
  logoPath: string | null;
  color: string | null;
  customerName: string | null;
  quotes: Section<PortalQuote>;
  documents: Section<PortalDocument>;
  payments: Section<PortalPayment>;
  acceptedQuotes: Section<PortalAcceptedQuote>;
  orders: Section<PortalOrder>;
  projects: Section<PortalProject>;
  tickets: Section<PortalTicket>;
  balance: PortalBalance | null;
  ticketForm: boolean;
  builtWith: boolean;
};

/** The page's answer, or null for any other shape (an error, never "not found"). */
export function publicPortalFrom(data: unknown): PublicPortal | null {
  const parsed = answerSchema.safeParse(data);
  if (!parsed.success) return null;
  const a = parsed.data;
  const map = <I, O>(s: { items: I[]; more: number } | null, fn: (item: I) => O | null): Section<O> =>
    s ? { items: s.items.map(fn).filter((x): x is O => x !== null), more: s.more } : null;
  return {
    businessName: a.business.name,
    logoPath: a.brand.logo,
    color: a.brand.color,
    customerName: a.customer.name,
    quotes: map(a.quotes, (q) => ({ number: q.number, title: q.title, totalAgorot: q.total_agorot, validUntil: q.valid_until, ref: q.ref })),
    documents: map(a.documents, (d) => ({
      typeLabel: DOCUMENT_TYPE_LABELS[d.type as keyof typeof DOCUMENT_TYPE_LABELS] ?? "מסמך",
      number: d.number,
      docDate: d.doc_date,
      amountAgorot: d.amount_agorot,
      ref: d.ref,
    })),
    // only a provider's https page is ever shown
    payments: map(a.payment_links, (p) => {
      const url = sendablePayUrl(p.url);
      return url ? { title: p.title, amountAgorot: p.amount_agorot, expiresOn: p.expires_on, url } : null;
    }),
    acceptedQuotes: map(a.accepted_quotes ?? null, (q) => ({
      number: q.number,
      title: q.title,
      totalAgorot: q.total_agorot,
      acceptedOn: q.accepted_on,
      ref: q.ref,
    })),
    orders: map(a.orders ?? null, (o) => ({
      number: o.number,
      statusLabel: ORDER_STATUS_LABELS[o.status as OrderStatus] ?? "הזמנה",
      totalAgorot: o.total_agorot,
      orderDate: o.order_date,
      ref: o.ref ?? null,
    })),
    projects: map(a.projects ?? null, (p) => ({
      name: p.name,
      stage: p.stage,
      stageDone: p.stage_done,
      tasksTotal: p.tasks_total,
      tasksDone: p.tasks_done,
      startDate: p.start_date,
      dueDate: p.due_date,
      completedOn: p.completed_on,
      note: p.note,
      noteOn: p.note_on,
    })),
    tickets: map(a.tickets ?? null, (t) => ({
      subject: t.subject,
      statusLabel: TICKET_STATUS_LABELS[t.status as TicketStatus] ?? "פנייה",
      openedOn: t.opened_on,
      closedOn: t.closed_on,
      repliesCount: t.replies_count,
      replies: t.replies.map((r) => ({ on: r.on, channelLabel: TICKET_CHANNEL_LABELS[r.channel as TicketChannel] ?? "אחר" })),
    })),
    balance: a.balance ? { openAgorot: a.balance.open_agorot, overdueAgorot: a.balance.overdue_agorot, creditAgorot: a.balance.credit_agorot } : null,
    ticketForm: a.ticket_form === true,
    builtWith: a.built_with,
  };
}

/** True when nothing is waiting for the customer in any section the business has. */
export function portalEmpty(p: PublicPortal): boolean {
  const balanceShown = p.balance !== null && (p.balance.openAgorot > 0 || p.balance.creditAgorot > 0);
  return !balanceShown && [p.quotes, p.documents, p.payments, p.acceptedQuotes, p.orders, p.projects, p.tickets].every((s) => !s || s.items.length === 0);
}

// TKT-02 portal tickets (owner, 31 December 2026): the customer opens a support ticket from the portal: subject and text only
// (no files), through public.portal_ticket_submit (service_role only).
export const PORTAL_TICKET_SUBJECT_MAX = 120;
export const PORTAL_TICKET_BODY_MAX = 2000;
export const portalTicketPath = (token: string) => `/api/forms/portal/${token}/ticket`;

const ticketBodySchema = z.object({
  subject: z.string().max(PORTAL_TICKET_SUBJECT_MAX * 4),
  body: z.string().max(PORTAL_TICKET_BODY_MAX * 4),
  website_url: z.string().max(500).optional().nullable(),
});

/** The posted ticket {subject, body, website_url?} (the honeypot), or null for any other shape. */
export function portalTicketFrom(data: unknown): { subject: string; body: string; honeypot: string | null } | null {
  const parsed = ticketBodySchema.safeParse(data);
  if (!parsed.success) return null;
  return { subject: parsed.data.subject, body: parsed.data.body, honeypot: parsed.data.website_url ?? null };
}

export const PORTAL_TICKET_TEXTS = {
  title: "פנייה חדשה",
  intro: "יש שאלה או בעיה? כתבו לנו כאן ונחזור אליכם.",
  subject: "נושא",
  body: "תוכן הפנייה",
  submit: "שליחה",
  pending: "שולחים…",
  sent: "הפנייה התקבלה. נחזור אליכם בהקדם.",
  subjectError: `נא לכתוב נושא, עד ${PORTAL_TICKET_SUBJECT_MAX} תווים.`,
  bodyError: `נא לכתוב את תוכן הפנייה, עד ${PORTAL_TICKET_BODY_MAX} תווים.`,
  unavailable: "אי אפשר לפתוח פנייה מכאן כרגע. לפרטים פנו לעסק.",
  notFound: "הקישור אינו זמין. לקבלת קישור פנו לעסק ששלח אותו.",
  error: "השליחה לא הצליחה. נסו שוב בעוד רגע.",
} as const;
