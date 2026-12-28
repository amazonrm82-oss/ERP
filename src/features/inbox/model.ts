// MSG-07: the conversation inbox's filters, labels and links. Pure, so the rules are unit-tested.

export const CONVERSATION_STATUSES = ["open", "waiting", "closed"] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

/** = the check constraint conversation_states_status (migration conversation_inbox). */
export const CONVERSATION_STATUS_LABELS: Record<ConversationStatus, string> = {
  open: "פתוחה",
  waiting: "ממתינה",
  closed: "סגורה",
};

export const CONVERSATION_CHANNELS = ["whatsapp", "sms", "email", "site"] as const;
export type ConversationChannel = (typeof CONVERSATION_CHANNELS)[number];

// ECM-03: site = the site widget's chat box (= the check constraint conversation_states_channels)
export const CHANNEL_LABELS: Record<ConversationChannel, string> = { whatsapp: "WhatsApp", sms: "SMS", email: "אימייל", site: "צ'אט באתר" };

export const INBOX_WHO = ["all", "mine", "unassigned"] as const;
export type InboxWho = (typeof INBOX_WHO)[number];

export const INBOX_PAGE_SIZE = 30;
// a page number past this is read as the last allowed one (the list is read with offsets)
export const INBOX_MAX_PAGE = 200;

export type InboxFilters = {
  who: InboxWho;
  // null = every status
  status: ConversationStatus | null;
  // null = every channel
  channel: ConversationChannel | null;
  page: number;
};

type Query = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function oneOf<T extends string>(list: readonly T[], value: string | undefined): T | null {
  return value !== undefined && (list as readonly string[]).includes(value) ? (value as T) : null;
}

/**
 * The URL's filters. With no status the inbox shows open conversations (the working view); `status=all` shows every
 * status. Anything unknown falls back to the default.
 */
export function parseInboxFilters(query: Query): InboxFilters {
  const statusRaw = one(query.status);
  const page = Number.parseInt(one(query.page) ?? "1", 10);
  return {
    who: oneOf(INBOX_WHO, one(query.who)) ?? "all",
    status: statusRaw === "all" ? null : (oneOf(CONVERSATION_STATUSES, statusRaw) ?? "open"),
    channel: oneOf(CONVERSATION_CHANNELS, one(query.channel)),
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, INBOX_MAX_PAGE) : 1,
  };
}

/** The inbox address with these filters (defaults left out, so the plain address is the default view). */
export function inboxHref(base: string, filters: InboxFilters, change: Partial<InboxFilters> = {}): string {
  const f = { ...filters, page: 1, ...change };
  const params = new URLSearchParams();
  if (f.who !== "all") params.set("who", f.who);
  if (f.status === null) params.set("status", "all");
  else if (f.status !== "open") params.set("status", f.status);
  if (f.channel) params.set("channel", f.channel);
  if (f.page > 1) params.set("page", String(f.page));
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}

export type ConversationKind = "lead" | "contact";

export function isConversationKind(value: string): value is ConversationKind {
  return value === "lead" || value === "contact";
}

/** The line under a conversation's name: who has it. */
export function assigneeText(assignedTo: string | null, userId: string, names: Map<string, string>): string {
  if (!assignedTo) return "לא מוקצית";
  if (assignedTo === userId) return "מוקצית אליי";
  return `מוקצית ל${names.get(assignedTo) ?? "נציג"}`;
}

/** The last message's direction, for the list. */
export function lastDirectionText(direction: string): string {
  return direction === "inbound" ? "הודעה אחרונה מהלקוח" : "הודעה אחרונה מהעסק";
}

/** The channels a conversation had, in a fixed order, as their labels. */
export function channelsText(channels: readonly string[]): string {
  return CONVERSATION_CHANNELS.filter((c) => channels.includes(c))
    .map((c) => CHANNEL_LABELS[c])
    .join(" · ");
}
