import { z } from "zod";

// CHN-04: partner referrals at platform level, from public.platform_partners() and platform_partner_orgs(partner). A partner
// is a person who refers businesses to Mexuz through a personal link (/?ref=<code>, owner (1006) ב; the older /go/signup?ref=<code> still works); the referred business may get
// extra trial days. Only ids, codes and counts are kept about a referral.

export const PARTNER_LABEL_MAX = 80;
export const PARTNER_DAYS_MAX = 60;

const partnerSchema = z.array(
  z.object({
    id: z.string().uuid(),
    code: z.string().regex(/^[0-9a-f]{16}$/),
    label: z.string(),
    has_user: z.boolean(),
    trial_extra_days: z.number().int().min(0).max(PARTNER_DAYS_MAX),
    active: z.boolean(),
    created_at: z.string(),
    orgs: z.number().int().min(0),
    trial: z.number().int().min(0),
    active_orgs: z.number().int().min(0),
    closed: z.number().int().min(0),
  }),
);
export type Partner = {
  id: string;
  code: string;
  label: string;
  hasUser: boolean;
  trialExtraDays: number;
  active: boolean;
  createdAt: string;
  orgs: number;
  trial: number;
  activeOrgs: number;
  closed: number;
};

export function partnersFrom(raw: unknown): Partner[] | null {
  const parsed = partnerSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.map((p) => ({
    id: p.id,
    code: p.code,
    label: p.label,
    hasUser: p.has_user,
    trialExtraDays: p.trial_extra_days,
    active: p.active,
    createdAt: p.created_at,
    orgs: p.orgs,
    trial: p.trial,
    activeOrgs: p.active_orgs,
    closed: p.closed,
  }));
}

const orgSchema = z.array(
  z.object({
    id: z.string().uuid(),
    name: z.string(),
    status: z.string(),
    deleted: z.boolean(),
    subscription_status: z.string().nullable(),
    plan_key: z.string().nullable(),
    trial_ends_at: z.string().nullable(),
    trial_extra_days: z.number().int().nullable(),
    created_at: z.string(),
  }),
);
export type PartnerOrg = {
  id: string;
  name: string;
  status: string;
  deleted: boolean;
  subscriptionStatus: string | null;
  planKey: string | null;
  trialEndsAt: string | null;
  trialExtraDays: number | null;
  createdAt: string;
};

export function partnerOrgsFrom(raw: unknown): PartnerOrg[] | null {
  const parsed = orgSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.map((o) => ({
    id: o.id,
    name: o.name,
    status: o.status,
    deleted: o.deleted,
    subscriptionStatus: o.subscription_status,
    planKey: o.plan_key,
    trialEndsAt: o.trial_ends_at,
    trialExtraDays: o.trial_extra_days,
    createdAt: o.created_at,
  }));
}

/** A referred business's state in Hebrew: trial, paying, closed or deleted. */
export function partnerOrgStateText(org: Pick<PartnerOrg, "status" | "deleted">): string {
  if (org.deleted) return "נמחק";
  if (org.status === "trial") return "בתקופת ניסיון";
  if (org.status === "active") return "פעיל";
  if (org.status === "past_due") return "פעיל, תשלום באיחור";
  if (org.status === "read_only") return "קריאה בלבד";
  if (org.status === "suspended") return "מושעה";
  if (org.status === "cancelled") return "בוטל";
  return org.status;
}

/** The label as the server keeps it: one line, spaces folded, 1..80 characters; null when it cannot be kept. */
export function partnerLabel(raw: string): string | null {
  const value = raw.replace(/\s+/g, " ").trim();
  if (value === "" || Array.from(value).length > PARTNER_LABEL_MAX || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

/** Whole days 0..60; null for anything else. */
export function partnerDays(raw: string): number | null {
  const value = raw.trim() === "" ? 0 : Number(raw.trim());
  return Number.isInteger(value) && value >= 0 && value <= PARTNER_DAYS_MAX ? value : null;
}
