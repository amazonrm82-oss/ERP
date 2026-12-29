import { z } from "zod";

import type { MembershipRole } from "@/lib/database.types";
import { canReceivePermissions } from "@/features/permissions/keys";

// CMP-01 / MSG-08: campaigns (owner (905) א). The rules live in the database (migration campaigns); this file holds the
// labels, the form schema and the pure helpers the screens share.

export const CAMPAIGN_CHANNELS = ["email", "sms", "whatsapp"] as const;
export type CampaignChannel = (typeof CAMPAIGN_CHANNELS)[number];
export const CAMPAIGN_CHANNEL_LABELS: Record<CampaignChannel, string> = { email: "אימייל", sms: "SMS", whatsapp: "WhatsApp" };

export const CAMPAIGN_STATUSES = ["draft", "approved", "sending", "done", "cancelled"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: "טיוטה",
  approved: "אושר, ממתין למועד",
  sending: "בשליחה",
  done: "נשלח",
  cancelled: "בוטל",
};

export const STATUS_TONES: Record<CampaignStatus, "neutral" | "accent" | "success" | "warning" | "danger"> = {
  draft: "neutral",
  approved: "accent",
  sending: "warning",
  done: "success",
  cancelled: "danger",
};

// WA's closed field list without deal_name (a campaign has no deal) = app.campaign_whatsapp_field_keys()
export const CAMPAIGN_WHATSAPP_FIELDS = ["first_name", "full_name", "business_name", "business_phone", "owner_name", "today"] as const;
export type CampaignWhatsappField = (typeof CAMPAIGN_WHATSAPP_FIELDS)[number];
export const CAMPAIGN_WHATSAPP_FIELD_LABELS: Record<CampaignWhatsappField, string> = {
  first_name: "שם פרטי של הלקוח",
  full_name: "שם מלא של הלקוח",
  business_name: "שם העסק",
  business_phone: "טלפון העסק",
  owner_name: "האחראי על הרשומה",
  today: "תאריך היום",
};

export const CAMPAIGN_RECIPIENTS_MAX = 10000;
// ids per call of public.campaign_set_recipients
export const CAMPAIGN_RECIPIENTS_CHUNK = 1000;

export const CAMPAIGNS_NOT_IN_PLAN = "קמפיינים אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את החבילה ב\"הגדרות > חבילה ושימוש\".";

/**
 * Who sees and drafts campaigns and sequences: owners, admins and managers, and a manager or member holding the PRM-01
 * key `mass_send`, unless the caller's custom role denies it (app.campaigns_readable / _writable). `granted` comes from
 * getMyPermissions().
 */
export function canReadCampaigns(role: MembershipRole, granted: readonly string[] = [], denied: readonly string[] = []): boolean {
  // PRM-03 (1032) א: a custom role that denies the key takes it away, also from a manager by role (= app.role_denies,
  // which never applies to an owner); `denied` comes from getMyDeniedPermissions()
  if (role !== "owner" && denied.includes("mass_send")) return false;
  return role === "owner" || role === "admin" || role === "manager" || (canReceivePermissions(role) && granted.includes("mass_send"));
}
export function canWriteCampaigns(role: MembershipRole, canWrite: boolean, granted: readonly string[] = [], denied: readonly string[] = []): boolean {
  return canWrite && canReadCampaigns(role, granted, denied);
}
/** Who approves and cancels: owners and admins only. */
export function canApproveCampaigns(role: MembershipRole): boolean {
  return role === "owner" || role === "admin";
}

export function isCampaignStatus(value: unknown): value is CampaignStatus {
  return typeof value === "string" && (CAMPAIGN_STATUSES as readonly string[]).includes(value);
}
export function isCampaignChannel(value: unknown): value is CampaignChannel {
  return typeof value === "string" && (CAMPAIGN_CHANNELS as readonly string[]).includes(value);
}

const optionalId = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.guid().nullable());

export const campaignSchema = z
  .object({
    name: z.string().trim().min(1, "שם הקמפיין הוא שדה חובה.").max(120, "עד 120 תווים."),
    channel: z.enum(CAMPAIGN_CHANNELS, { error: "בחרו ערוץ." }),
    segment_id: optionalId,
    template_id: optionalId,
    // a datetime-local value (the business zone is applied by the action)
    scheduled_at: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "מועד לא תקין.").nullable()),
    attribution_days: z.coerce.number().int("מספר שלם.").min(1, "בין 1 ל-365.").max(365, "בין 1 ל-365."),
    whatsapp_fields: z.array(z.enum(CAMPAIGN_WHATSAPP_FIELDS)).max(3),
    // CMP-05: a second subject for an email campaign (the database checks its merge fields again)
    subject_b: z.preprocess(
      (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null),
      z
        .string()
        .max(200, "עד 200 תווים.")
        .refine((v) => !/\p{Cc}/u.test(v), "שורה אחת בלבד.")
        .nullable(),
    ),
    ab_share: z.coerce.number().int("מספר שלם.").min(10, "בין 10 ל-50.").max(50, "בין 10 ל-50."),
    ab_wait_hours: z.coerce.number().int("מספר שלם.").min(1, "בין 1 ל-72.").max(72, "בין 1 ל-72."),
  })
  .strict();
export type CampaignInput = z.infer<typeof campaignSchema>;

export type CampaignCost = {
  unit?: string;
  per_message?: number | null;
  total?: number | null;
  balance?: number | null;
  enough?: boolean;
  cap?: number | null;
  used?: number | null;
  left?: number | null;
  day_cap?: number | null;
  // WA-07: the WhatsApp template's category, whose price the wallet is charged
  category?: string;
};
export type CampaignEstimate = {
  recipients: number;
  eligible: number;
  no_address: number;
  no_consent: number;
  channel: string;
  cost: CampaignCost;
  paused: boolean;
};

export function readEstimate(raw: unknown): CampaignEstimate | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (typeof r.eligible !== "number") return null;
  const cost = r.cost && typeof r.cost === "object" ? (r.cost as CampaignCost) : {};
  return {
    recipients: num(r.recipients),
    eligible: num(r.eligible),
    no_address: num(r.no_address),
    no_consent: num(r.no_consent),
    channel: typeof r.channel === "string" ? r.channel : "",
    cost,
    paused: r.paused === true,
  };
}

const shekels = (agorot: number) => `${(agorot / 100).toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₪`;
const n = (v: number) => v.toLocaleString("he-IL");

/** One line per cost fact of the estimate, in plain Hebrew. */
export function costLines(estimate: CampaignEstimate): string[] {
  const c = estimate.cost;
  const lines: string[] = [];
  if (c.unit === "sms_segments") {
    lines.push(`כ-${n(c.per_message ?? 1)} מקטעים להודעה, כ-${n(c.total ?? 0)} מקטעים בסך הכל (הערכה; החיוב לפי הטקסט שנשלח בפועל).`);
    lines.push(c.balance === null || c.balance === undefined ? "יתרת ה-SMS לא נטענה." : `יתרת SMS: ${n(c.balance)} מקטעים.`);
  } else if (c.unit === "agorot") {
    const kind = c.category === "utility" ? "עדכון (utility)" : "שיווק";
    if (c.per_message === null || c.per_message === undefined) lines.push(`אין מחיר להודעת ${kind} ב-WhatsApp, ולכן לא תישלח אף הודעה.`);
    else lines.push(`${shekels(Number(c.per_message))} להודעה, כ-${shekels(c.total ?? 0)} בסך הכל.`);
    lines.push(c.balance === null || c.balance === undefined ? "ארנק ה-WhatsApp לא נטען." : `יתרת הארנק: ${shekels(c.balance)}.`);
  } else if (c.unit === "emails") {
    lines.push(`${n(c.total ?? 0)} אימיילים.`);
    if (c.cap !== null && c.cap !== undefined) lines.push(`נשארו החודש ${n(c.left ?? 0)} מתוך תקרה של ${n(c.cap)} אימיילים שיווקיים.`);
    if (c.day_cap !== null && c.day_cap !== undefined) lines.push(`החבילה שולחת עד ${n(c.day_cap)} אימיילים שיווקיים ביום; השאר יישלחו בימים הבאים.`);
  }
  if (c.enough === false) lines.push("היתרה או התקרה לא מספיקות לכל ההודעות: חלק מהן ימתינו עד שתיטען יתרה או שהתקרה תוגדל.");
  if (estimate.paused) lines.push("השליחה ללקוחות עצורה עכשיו: ההודעות ימתינו עד שתחודש.");
  return lines;
}

/** CMP-03: the campaign report as public.campaign_report answers it (counts only). */
export type CampaignReport = {
  counts: {
    recipients: number;
    pending: number;
    skipped: number;
    cancelled: number;
    queued: number;
    waiting: number;
    sent: number;
    delivered: number;
    failed: number;
    skippedBy: Record<string, number>;
    refusedBy: Record<string, number>;
  };
  // EML-06 (990) א, (1028) א: opens and clicks where the business counted them; null = not measured
  tracked: boolean;
  clicksTracked: boolean;
  opened: number | null;
  clicked: number | null;
  unsubscribed: number;
  wonDeals: number;
  revenueAgorot: number;
  attributionDays: number;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v ?? 0) || 0);
const countMap = (v: unknown): Record<string, number> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (/^[a-z_]{1,40}$/.test(k)) out[k] = num(n);
  }
  return out;
};

/** Reads the report's answer; null when the caller may not see it or the campaign is gone. */
export function readReport(raw: unknown): CampaignReport | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.allowed !== true || r.found !== true) return null;
  const c = (r.counts && typeof r.counts === "object" ? r.counts : {}) as Record<string, unknown>;
  return {
    counts: {
      recipients: num(c.recipients),
      pending: num(c.pending),
      skipped: num(c.skipped),
      cancelled: num(c.cancelled),
      queued: num(c.queued),
      waiting: num(c.waiting),
      sent: num(c.sent),
      delivered: num(c.delivered),
      failed: num(c.failed),
      skippedBy: countMap(c.skipped_by),
      refusedBy: countMap(c.refused_by),
    },
    tracked: r.tracked === true,
    clicksTracked: r.clicks_tracked === true,
    opened: r.tracked === true && r.opened !== null && r.opened !== undefined ? num(r.opened) : null,
    clicked: r.tracked === true && r.clicked !== null && r.clicked !== undefined ? num(r.clicked) : null,
    unsubscribed: num(r.unsubscribed),
    wonDeals: num(r.won_deals),
    revenueAgorot: num(r.revenue_agorot),
    attributionDays: num(r.attribution_days),
  };
}

/**
 * Owner (946) ב: a campaign's messages go at half the channel's rate a minute (app.campaign_rate_per_minute; the queue's
 * own rate is 60/30/20), so every other message of the business keeps at least half of each minute.
 */
export const CAMPAIGN_RATE_PER_MINUTE: Record<CampaignChannel, number> = { email: 30, sms: 15, whatsapp: 10 };

/** Under the estimate: what happens at send time ((969) ב: the segment and the consent again; (946) ב: half the rate). */
export const CAMPAIGN_SEND_NOTE =
  "לפני כל שליחה בודקים שוב שהנמען עדיין בסגמנט ושיש לו הסכמה לדיוור. הקמפיין נשלח בחצי מהקצב הרגיל, כך שהודעות שירות של העסק (כמו תזכורות לפגישות) לא מחכות מאחוריו.";

/** Why a recipient was skipped (app.campaign_enqueue_one's codes). */
export const SKIP_REASON_LABELS: Record<string, string> = {
  no_address: "אין כתובת בערוץ",
  consent: "אין הסכמה לדיוור",
  record_gone: "הרשומה נמחקה",
  whatsapp_unavailable: "WhatsApp לא זמין בעסק",
  template: "התבנית כבר לא מתאימה",
  variables: "לא ניתן למלא את ערכי התבנית",
  channel_unavailable: "הערוץ לא זמין",
  // owner (969) ב: judged again against the segment when the message is queued (app.campaign_segment_refusal)
  segment_left: "כבר לא בסגמנט",
  segment_gone: "הסגמנט נמחק",
  segment_unjudged: "לא ניתן לבדוק את תנאי הסגמנט",
  error: "שגיאה",
  other: "אחר",
};

/** CMP-05: the subject test's state as public.campaign_ab_status answers it. */
export type CampaignAbCounts = { queued: number; sent: number; opened: number; clicked: number };
export type CampaignAbStatus = {
  test: boolean;
  share: number;
  waitHours: number;
  startedAt: string | null;
  decideFrom: string | null;
  winner: "a" | "b" | null;
  decidedAt: string | null;
  how: "opens" | "owner" | null;
  waiting: boolean;
  // delta review 4: no test message sent within the wait from the test's start; left to an owner or admin
  nothingSent: boolean;
  counts: { a: CampaignAbCounts; b: CampaignAbCounts };
};

export function readAbStatus(raw: unknown): CampaignAbStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const counts = (v: unknown): CampaignAbCounts => {
    const c = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    return { queued: num(c.queued), sent: num(c.sent), opened: num(c.opened), clicked: num(c.clicked) };
  };
  const all = r.counts && typeof r.counts === "object" ? (r.counts as Record<string, unknown>) : {};
  return {
    test: r.test === true,
    share: num(r.share),
    waitHours: num(r.wait_hours),
    startedAt: str(r.started_at),
    decideFrom: str(r.decide_from),
    winner: r.winner === "a" || r.winner === "b" ? r.winner : null,
    decidedAt: str(r.decided_at),
    how: r.how === "opens" || r.how === "owner" ? r.how : null,
    waiting: r.waiting === true,
    nothingSent: r.nothing_sent === true,
    counts: { a: counts(all.a), b: counts(all.b) },
  };
}
