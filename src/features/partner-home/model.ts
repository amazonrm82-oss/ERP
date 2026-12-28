import { z } from "zod";

// CHN-04, owner (1005) ב: a partner who has a Mexuz account sees their own referral link and the businesses they referred,
// from public.partner_home() (the signed-in person only; never another partner's data, never a business id).

export const partnerHomePath = "/app/partner";

const orgSchema = z.object({
  name: z.string().nullable(),
  status: z.string(),
  deleted: z.boolean(),
  subscription_status: z.string().nullable(),
  plan_key: z.string().nullable(),
  plan_name: z.string().nullable(),
  trial_ends_at: z.string().nullable(),
  trial_extra_days: z.number().int().nullable(),
  created_at: z.string(),
});

const homeSchema = z.array(
  z.object({
    code: z.string().regex(/^[0-9a-f]{16}$/),
    active: z.boolean(),
    trial_extra_days: z.number().int().min(0).max(60),
    created_at: z.string(),
    orgs: z.array(orgSchema),
  }),
);

export type PartnerHomeOrg = {
  name: string | null;
  status: string;
  deleted: boolean;
  planName: string | null;
  trialEndsAt: string | null;
  createdAt: string;
};
export type PartnerHome = { code: string; active: boolean; trialExtraDays: number; orgs: PartnerHomeOrg[] };

/** public.partner_home()'s answer; null when it does not read. */
export function partnerHomeFrom(raw: unknown): PartnerHome[] | null {
  const parsed = homeSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.map((p) => ({
    code: p.code,
    active: p.active,
    trialExtraDays: p.trial_extra_days,
    orgs: p.orgs.map((o) => ({
      name: o.name,
      status: o.status,
      deleted: o.deleted,
      planName: o.plan_name ?? o.plan_key,
      trialEndsAt: o.trial_ends_at,
      createdAt: o.created_at,
    })),
  }));
}
