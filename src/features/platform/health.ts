// TRU-05: the health score of a business in the platform panel. The rule is defined once, in the database
// (app.org_health_rule, migration 021433); healthRule() mirrors it and both are checked against
// tests/unit/fixtures/org-health.json. The facts are counts only (app.org_health_facts), never customer data.

import type { BadgeTone } from "@/components/ui/badge";
import { CHECKLIST_ITEM_COUNT } from "@/features/setup/checklist";

export type HealthFacts = {
  sign_ins: number;
  sign_ins_prev: number;
  active_users: number;
  members: number;
  leads: number;
  leads_prev: number;
  setup_done: number;
  setup_total: number;
  activated: boolean;
  age_days: number;
};

export type HealthReason = "sign_ins_dropped" | "leads_dropped" | "no_active_users";
export type HealthBand = "good" | "fair" | "weak";
export type HealthScore = { score: number; band: HealthBand; weakening: boolean; reasons: HealthReason[] };
export type OrgHealth = HealthFacts & HealthScore;

/** The setup checklist the database judges for the platform: the same items as USR-04's (src/features/setup/checklist.ts). */
export const HEALTH_SETUP_TOTAL = CHECKLIST_ITEM_COUNT;

const n = (v: number) => (Number.isFinite(v) ? Math.max(Math.trunc(v), 0) : 0);

export function healthRule(facts: HealthFacts): HealthScore {
  const s = n(facts.sign_ins);
  const sp = n(facts.sign_ins_prev);
  const a = n(facts.active_users);
  const m = n(facts.members);
  const l = n(facts.leads);
  const lp = n(facts.leads_prev);
  const d = n(facts.setup_done);
  const t = n(facts.setup_total);
  const age = n(facts.age_days);
  const score =
    Math.min(s, 20) +
    (m === 0 ? 0 : Math.floor((25 * Math.min(a, m)) / m)) +
    Math.floor((5 * Math.min(l, 10)) / 2) +
    (t === 0 ? 0 : Math.floor((20 * Math.min(d, t)) / t)) +
    (facts.activated ? 10 : 0);
  const reasons: HealthReason[] = [];
  if (age >= 60 && sp >= 4 && s * 2 <= sp) reasons.push("sign_ins_dropped");
  if (age >= 60 && lp >= 4 && l * 2 <= lp) reasons.push("leads_dropped");
  if (age >= 14 && m > 0 && a === 0) reasons.push("no_active_users");
  return { score, band: score >= 60 ? "good" : score >= 30 ? "fair" : "weak", weakening: reasons.length > 0, reasons };
}

export const HEALTH_BAND_TONES: Record<HealthBand, BadgeTone> = { good: "success", fair: "warning", weak: "danger" };

export const HEALTH_BAND_LABELS: Record<HealthBand, string> = { good: "תקין", fair: "בינוני", weak: "חלש" };

export const HEALTH_REASON_LABELS: Record<HealthReason, string> = {
  sign_ins_dropped: "הכניסות ירדו לחצי או פחות מהחודש הקודם",
  leads_dropped: "הלידים ירדו לחצי או פחות מהחודש הקודם",
  no_active_users: "אף משתמש לא נכנס ב-14 הימים האחרונים",
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const BANDS = new Set<string>(["good", "fair", "weak"]);
const REASONS = new Set<string>(Object.keys(HEALTH_REASON_LABELS));

/** One business's answer from platform_org_health / platform_health_watch, or null when it is not one. */
export function parseOrgHealth(value: unknown): OrgHealth | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.score !== "number" || typeof v.band !== "string" || !BANDS.has(v.band)) return null;
  return {
    sign_ins: num(v.sign_ins),
    sign_ins_prev: num(v.sign_ins_prev),
    active_users: num(v.active_users),
    members: num(v.members),
    leads: num(v.leads),
    leads_prev: num(v.leads_prev),
    setup_done: num(v.setup_done),
    setup_total: num(v.setup_total),
    activated: v.activated === true,
    age_days: num(v.age_days),
    score: v.score,
    band: v.band as HealthBand,
    weakening: v.weakening === true,
    reasons: Array.isArray(v.reasons) ? (v.reasons.filter((r) => typeof r === "string" && REASONS.has(r)) as HealthReason[]) : [],
  };
}
