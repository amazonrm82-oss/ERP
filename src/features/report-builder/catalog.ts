// RPT-04: the closed catalog of the report builder. It mirrors app.report_builder_builtin() and app.report_builder_object()
// (migration 20261006021411_report_builder.sql); test 425 compares the keys, kinds and flags. The database builds every
// query from its own copy; this one gives the screen its labels and choices.

// the timeline (activities) waits: its read rule is too slow per entry at size (review H1)
export const RB_OBJECTS = ["lead", "contact", "company", "deal", "task", "meeting"] as const;
export type RbObject = (typeof RB_OBJECTS)[number];

export type RbKind = "text" | "select" | "user" | "tag" | "number" | "checkbox" | "date" | "day";

export type RbField = {
  key: string;
  label: string;
  kind: RbKind;
  // a select whose values are codes, with their labels here
  plain?: boolean;
  options?: ReadonlyArray<{ value: string; label: string }>;
  group?: boolean;
  sum?: boolean;
  money?: boolean;
};

// maxDays: every run reads one range of the object's own date field, cut to its last maxDays (its read rule is costly per row)
export const RB_OBJECT_INFO: Record<RbObject, { dateKey: string; hasTeam: boolean; hasCustom: boolean; maxDays: number | null }> = {
  lead: { dateKey: "created", hasTeam: true, hasCustom: true, maxDays: null },
  contact: { dateKey: "created", hasTeam: true, hasCustom: true, maxDays: null },
  company: { dateKey: "created", hasTeam: true, hasCustom: true, maxDays: null },
  deal: { dateKey: "created", hasTeam: true, hasCustom: true, maxDays: null },
  task: { dateKey: "created", hasTeam: true, hasCustom: false, maxDays: 366 },
  meeting: { dateKey: "starts", hasTeam: false, hasCustom: false, maxDays: 366 },
};

const DEAL_STATUS = [
  { value: "open", label: "פתוחה" },
  { value: "won", label: "נסגרה בהצלחה" },
  { value: "lost", label: "הפסד" },
] as const;
const TASK_STATUS = [
  { value: "open", label: "פתוחה" },
  { value: "done", label: "בוצעה" },
  { value: "cancelled", label: "בוטלה" },
] as const;
const TASK_TYPE = [
  { value: "call", label: "שיחה" },
  { value: "meeting", label: "פגישה" },
  { value: "todo", label: "משימה" },
  { value: "follow_up", label: "מעקב" },
] as const;
const MEETING_STATUS = [
  { value: "planned", label: "מתוכננת" },
  { value: "held", label: "התקיימה" },
  { value: "no_show", label: "לא הגיע" },
  { value: "cancelled", label: "בוטלה" },
] as const;

const owner = (label = "אחראי"): RbField => ({ key: "owner", label, kind: "user", group: true });
const team: RbField = { key: "team", label: "צוות", kind: "select", group: true };
const tag: RbField = { key: "tag", label: "תגית", kind: "tag" };
const created: RbField = { key: "created", label: "תאריך יצירה", kind: "date", group: true };
const source: RbField = { key: "source", label: "מקור", kind: "select", group: true };

export const RB_FIELDS: Record<RbObject, RbField[]> = {
  lead: [
    { key: "name", label: "שם", kind: "text" },
    { key: "company", label: "חברה", kind: "text", group: true },
    { key: "campaign", label: "קמפיין", kind: "text", group: true },
    { key: "status", label: "סטטוס", kind: "select", group: true },
    source,
    owner(),
    team,
    tag,
    { key: "score", label: "ציון", kind: "number", sum: true },
    { key: "budget", label: "תקציב", kind: "number", sum: true, money: true },
    { key: "converted", label: "הומר", kind: "checkbox", group: true },
    created,
    { key: "last_contact", label: "מגע אחרון", kind: "date", group: true },
    { key: "converted_at", label: "תאריך המרה", kind: "date", group: true },
  ],
  contact: [
    { key: "name", label: "שם", kind: "text" },
    { key: "job_title", label: "תפקיד", kind: "text", group: true },
    { key: "city", label: "עיר", kind: "text", group: true },
    { key: "type", label: "סוג", kind: "select", group: true },
    source,
    owner(),
    team,
    tag,
    created,
    { key: "last_contact", label: "מגע אחרון", kind: "date", group: true },
  ],
  company: [
    { key: "name", label: "שם", kind: "text" },
    { key: "industry", label: "תחום", kind: "text", group: true },
    { key: "city", label: "עיר", kind: "text", group: true },
    { key: "type", label: "סוג", kind: "select", group: true },
    owner(),
    team,
    tag,
    created,
  ],
  deal: [
    { key: "name", label: "שם", kind: "text" },
    { key: "pipeline", label: "תהליך מכירה", kind: "select", group: true },
    { key: "stage", label: "שלב", kind: "select", group: true },
    { key: "status", label: "מצב", kind: "select", plain: true, options: DEAL_STATUS, group: true },
    source,
    owner(),
    team,
    tag,
    { key: "amount", label: "סכום", kind: "number", sum: true, money: true },
    { key: "probability", label: "סיכוי", kind: "number", sum: true },
    created,
    { key: "expected_close", label: "צפי סגירה", kind: "day", group: true },
    { key: "closed", label: "תאריך סגירה", kind: "date", group: true },
  ],
  task: [
    { key: "title", label: "כותרת", kind: "text" },
    { key: "status", label: "מצב", kind: "select", plain: true, options: TASK_STATUS, group: true },
    { key: "task_type", label: "סוג", kind: "select", plain: true, options: TASK_TYPE, group: true },
    owner(),
    team,
    created,
    { key: "due", label: "מועד", kind: "date", group: true },
    { key: "completed", label: "תאריך ביצוע", kind: "date", group: true },
  ],
  meeting: [
    { key: "title", label: "כותרת", kind: "text" },
    { key: "status", label: "מצב", kind: "select", plain: true, options: MEETING_STATUS, group: true },
    owner("מארגן"),
    { key: "meeting_type", label: "סוג פגישה", kind: "select", group: true },
    { key: "starts", label: "מועד הפגישה", kind: "date", group: true },
    created,
  ],
};

export function isRbObject(value: unknown): value is RbObject {
  return typeof value === "string" && (RB_OBJECTS as readonly string[]).includes(value);
}

export const DATE_BUCKETS = ["day", "week", "month"] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];
export const DATE_BUCKET_LABELS: Record<DateBucket, string> = { day: "לפי יום", week: "לפי שבוע", month: "לפי חודש" };

export const METRIC_FNS = ["count", "sum", "avg", "median"] as const;
export type MetricFn = (typeof METRIC_FNS)[number];
export const METRIC_LABELS: Record<MetricFn, string> = { count: "ספירה", sum: "סכום", avg: "ממוצע", median: "חציון" };

export const VIEWS = ["table", "bars", "line", "funnel", "number"] as const;
export type RbView = (typeof VIEWS)[number];
export const VIEW_LABELS: Record<RbView, string> = {
  table: "טבלה",
  bars: "עמודות",
  line: "קו לאורך זמן",
  funnel: "משפך",
  number: "מספר עם השוואה לתקופה הקודמת",
};

export const SHARE_ROLES = ["manager", "member", "viewer"] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];
export const SHARE_ROLE_LABELS: Record<ShareRole, string> = { manager: "מנהלי צוות", member: "נציגים", viewer: "צופים" };
