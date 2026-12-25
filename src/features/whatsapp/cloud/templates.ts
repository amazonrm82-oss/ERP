// WA-04: the business's WhatsApp Cloud templates (public.whatsapp_cloud_templates) and the rules of a person's send. The
// database is the judge (021498); these mirror its pure rules so a form can say what is wrong before it is sent:
// templateVariables() = app.whatsapp_template_variables, variableProblem() = app.whatsapp_variable_ok, fillCloudTemplate()
// = app.whatsapp_template_fill (shared fixture tests/unit/fixtures/whatsapp-template-variables.json).

export const CLOUD_TEMPLATE_CATEGORIES = ["utility", "marketing", "authentication"] as const;
export type CloudTemplateCategory = (typeof CLOUD_TEMPLATE_CATEGORIES)[number];
export const CLOUD_TEMPLATE_LANGUAGES = ["he", "en"] as const;
export type CloudTemplateLanguage = (typeof CLOUD_TEMPLATE_LANGUAGES)[number];
export const CLOUD_TEMPLATE_STATUSES = ["draft", "pending", "approved", "rejected", "paused"] as const;
export type CloudTemplateStatus = (typeof CLOUD_TEMPLATE_STATUSES)[number];

export const CATEGORY_LABELS: Record<CloudTemplateCategory, string> = {
  utility: "עדכון שירות",
  marketing: "שיווק",
  authentication: "קוד אימות",
};
export const LANGUAGE_LABELS: Record<CloudTemplateLanguage, string> = { he: "עברית", en: "אנגלית" };
export const STATUS_LABELS: Record<CloudTemplateStatus, string> = {
  draft: "טיוטה",
  pending: "ממתינה לאישור WhatsApp",
  approved: "מאושרת",
  rejected: "נדחתה",
  paused: "מושהית",
};

export const TEMPLATE_NAME = /^[a-z0-9_]{1,100}$/;
export const TEMPLATE_BODY_MAX = 1024;
export const TEMPLATE_VARIABLES_MAX = 20;
export const FREE_TEXT_MAX = 4096;
export const VARIABLE_MAX = 1000;

/** The number of variables {{1}}..{{n}} (each once or more, none skipped, n <= 20); 0 = none; -1 = invalid. */
export function templateVariables(body: string): number {
  const all = [...body.matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1]);
  if (all.some((inner) => !/^[0-9]{1,2}$/.test(inner))) return -1;
  const numbers = new Set(all.map((inner) => Number(inner)));
  if (numbers.size === 0) return 0;
  const max = Math.max(...numbers);
  if (numbers.has(0) || max > TEMPLATE_VARIABLES_MAX || max !== numbers.size) return -1;
  return max;
}

/**
 * Israel's spam law for a MARKETING template (the WhatsApp counterpart of marketingEnvelope()): the text begins with
 * "פרסומת" and carries an opt-out instruction: the reply word הסר in quotation marks (any of " ' ״ “ ” on each side), e.g.
 * להסרה השיבו "הסר"; a bare הסר ("הסר דאגות") is no instruction. The database
 * judges the same rule (app.whatsapp_marketing_envelope_problem; shared fixture whatsapp-marketing-envelope.json).
 */
export const MARKETING_PREFIX = "פרסומת";
export const MARKETING_OPTOUT_EXAMPLE = 'להסרה השיבו "הסר"';
export function marketingEnvelopeProblem(body: string): "prefix" | "optout" | null {
  // spaces, tabs and line breaks only, as the database's trim (never other invisible characters)
  const text = body.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
  if (!text.startsWith(MARKETING_PREFIX)) return "prefix";
  if (!/["'״“”]הסר["'״“”]/.test(text)) return "optout";
  return null;
}

const CONTROL = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** A variable's value Meta accepts: 1..1000 characters, no line break or tab, never 4 spaces in a row. */
export function variableProblem(value: string): "empty" | "too_long" | "line_break" | "spaces" | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "empty";
  if ([...trimmed].length > VARIABLE_MAX) return "too_long";
  if (/[\t\n\r]/.test(value) || CONTROL.test(value)) return "line_break";
  if (value.includes("    ")) return "spaces";
  return null;
}

/**
 * A body with its values in place, in one pass (= app.whatsapp_template_fill, RVW-212): a value holding "{{1}}" is never
 * read as a placeholder again; a number without a value stays as written.
 */
export function fillCloudTemplate(body: string, values: readonly string[]): string {
  return body.replace(/\{\{([1-9][0-9]{0,5})\}\}/g, (token, n: string) => {
    const i = Number(n);
    return i <= values.length ? values[i - 1] : token;
  });
}

/** Free text a person sends inside the window: 1..4096 characters after trimming, line breaks kept. */
export function freeTextProblem(text: string): "empty" | "too_long" | "control" | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "empty";
  if ([...trimmed].length > FREE_TEXT_MAX) return "too_long";
  if (CONTROL.test(text)) return "control";
  return null;
}

/** The customer's 24-hour window: open until the newest inbound WhatsApp message + 24 hours (null = never opened). */
export const WINDOW_HOURS = 24;
export function windowUntil(lastInboundAt: string | null): Date | null {
  if (!lastInboundAt) return null;
  const at = Date.parse(lastInboundAt);
  return Number.isNaN(at) ? null : new Date(at + WINDOW_HOURS * 3_600_000);
}
export function windowOpen(lastInboundAt: string | null, now: number = Date.now()): boolean {
  const until = windowUntil(lastInboundAt);
  return until !== null && until.getTime() > now;
}

export function isCloudTemplateStatus(value: unknown): value is CloudTemplateStatus {
  return typeof value === "string" && (CLOUD_TEMPLATE_STATUSES as readonly string[]).includes(value);
}
export function isCloudTemplateCategory(value: unknown): value is CloudTemplateCategory {
  return typeof value === "string" && (CLOUD_TEMPLATE_CATEGORIES as readonly string[]).includes(value);
}

// PKG-03 (owner (773) ג): a utility template with exactly 3 variables can be the business's punch card notice of a kind
// (whatsapp_cloud_templates.punch_card_kind; the guard judges it again, hint whatsapp_template:punch_card)
export const PUNCH_CARD_KINDS = ["low", "expiry"] as const;
export type PunchCardKind = (typeof PUNCH_CARD_KINDS)[number];
export const PUNCH_CARD_KIND_LABELS: Record<PunchCardKind, string> = {
  low: "כרטיסייה: נשארו מעט כניסות",
  expiry: "כרטיסייה: התוקף מתקרב",
};
export const PUNCH_CARD_VARIABLES = 3;
export function isPunchCardKind(value: unknown): value is PunchCardKind {
  return typeof value === "string" && (PUNCH_CARD_KINDS as readonly string[]).includes(value);
}
// (821) א: a utility template with exactly 3 variables can be the business's automatic message of a kind
// (whatsapp_cloud_templates.automatic_kind; the guard judges it again, hint whatsapp_template:automatic). Meetings: {{1}} the
// customer's first name, {{2}} the date, {{3}} the time; collection: {{1}} first name, {{2}} the document, {{3}} the amount owed.
export const AUTOMATIC_KINDS = ["meeting_confirm", "meeting_moved", "meeting_day", "meeting_hour", "collection_reminder"] as const;
export type AutomaticKind = (typeof AUTOMATIC_KINDS)[number];
export const AUTOMATIC_KIND_LABELS: Record<AutomaticKind, string> = {
  meeting_confirm: "פגישה: אישור (שם פרטי, תאריך, שעה)",
  meeting_moved: "פגישה: מועד חדש (שם פרטי, תאריך, שעה)",
  meeting_day: "פגישה: תזכורת יום לפני (שם פרטי, תאריך, שעה)",
  meeting_hour: "פגישה: תזכורת שעה לפני (שם פרטי, תאריך, שעה)",
  collection_reminder: "תזכורת לתשלום (שם פרטי, מסמך, סכום)",
};
export function isAutomaticKind(value: unknown): value is AutomaticKind {
  return typeof value === "string" && (AUTOMATIC_KINDS as readonly string[]).includes(value);
}
/** Whether a template may carry the automatic mark (= the guard's rule: utility, 3 variables, no punch card mark). */
export function automaticMarkable(template: { category: CloudTemplateCategory; variables: number; punchCardKind: string | null }): boolean {
  return template.category === "utility" && template.variables === PUNCH_CARD_VARIABLES && template.punchCardKind === null;
}
/** Owner (884) ב: the automatic kinds a template may be marked with (a meeting link button: meeting messages only). */
export function automaticKindsFor(template: { meetingLinkButton: boolean }): AutomaticKind[] {
  return AUTOMATIC_KINDS.filter((k) => !template.meetingLinkButton || k !== "collection_reminder");
}

// Owner (884) ב: a utility template may carry ONE URL button whose address ends in the customer's CAL-10b change or cancel
// link: Meta's dynamic suffix {{1}} is the link's token, which the composer mints at send time (button_url_suffix). Only on
// a meeting message; the guard judges it again (hint whatsapp_template:button). The text: 1..25 characters (Meta's limit).
export const BUTTON_TEXT_MAX = 25;
/** = app.signup_invisible_class(): control, bidi, zero-width, variation selectors, tags (the guard refuses them). */
// eslint-disable-next-line no-control-regex
export const BUTTON_TEXT_INVISIBLE = /[\u0001-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;
/** The button's address as the template is submitted to Meta (the base is NEXT_PUBLIC_SITE_URL). */
export function meetingLinkButtonUrl(siteUrl: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/f/book/manage/{{1}}`;
}
/** Whether a template may carry the punch card mark (= the guard's rule). */
export function punchCardMarkable(template: { category: CloudTemplateCategory; variables: number; meetingLinkButton?: boolean }): boolean {
  return template.category === "utility" && template.variables === PUNCH_CARD_VARIABLES && !template.meetingLinkButton;
}
