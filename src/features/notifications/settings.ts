// Every kind of notification (USR-06, migration 0068). The database checks
// notifications.type and notification_settings against the same list; keep
// the two in step. 'system' (security notices) always arrives and is not listed.
//
// group: where the kind sits on the settings screen.
// shown: false for a kind whose feature is not built yet. It is accepted by
// the database already, and its choice stays "all" until it is shown.
export const NOTIFICATION_KINDS = [
  { key: "assigned", label: "רשומה או משימה הוקצתה לי", group: "records", shown: true },
  { key: "lead_new", label: "ליד חדש נכנס", group: "records", shown: true },
  { key: "inquiry", label: "ליד או איש קשר פנו שוב", group: "records", shown: true },
  { key: "mention", label: "הזכירו אותי בהערה", group: "records", shown: true },
  { key: "follow", label: "עדכונים ברשומות שבמעקב שלי", group: "records", shown: true },
  { key: "response_overdue", label: "ליד מחכה למענה יותר מהזמן שנקבע", group: "records", shown: true },
  { key: "task_reminder", label: "תזכורות למשימות", group: "calendar", shown: true },
  { key: "meeting_scheduled", label: "נקבעה לי פגישה", group: "calendar", shown: true },
  { key: "meeting_reminder", label: "תזכורות לפגישות", group: "calendar", shown: true },
  // CAL-10b: a customer cancelled or moved a meeting through their personal link
  { key: "meeting_cancelled", label: "פגישה שלי בוטלה", group: "calendar", shown: true },
  // QUO-10 (owner, 18 October 2026): the customer opened a quote for the first time
  { key: "quote_viewed", label: "לקוח פתח הצעת מחיר", group: "money", shown: true },
  // QUO-09: the customer accepted or declined a quote (built, so it can be muted too)
  { key: "quote", label: "הצעת מחיר אושרה, נדחתה או פג תוקפה", group: "money", shown: true },
  // PAY-07 (owner, 21 October 2026, answer 4): a payment was received
  { key: "payment", label: "תשלום התקבל", group: "money", shown: true },
  // APR-02: an approval was asked of me before a quote is sent, or my request was decided
  { key: "approval", label: "בקשות אישור להצעות מחיר והתשובות עליהן", group: "money", shown: true },
  // PKG-03 (owner, 4 November 2026, answer (132) ב): a punch card has few entries left or its last day is near
  { key: "punch_card", label: "כרטיסייה: נשארו מעט כניסות או שהתוקף מתקרב", group: "money", shown: true },
  // SGN-03 (owner, 11 November 2026, answer (248) ב): a task to remind a customer who has not signed a document yet
  { key: "signature_reminder", label: "תזכורת: מסמך לחתימה שעוד לא נחתם", group: "calendar", shown: true },
  // LIB-02: the customer opened a library item the person sent by a tracked link (once a day per link)
  // REC-12 (owner, 2 December 2026, answer (629) ב): a record was shared with me
  { key: "record_shared", label: "שיתפו איתי רשומה", group: "records", shown: true },
  // MSG-07 (owner, 15 December 2026, answer (765) א): a person gave me a conversation of the inbox
  { key: "conversation_assigned", label: "הקצו לי שיחה בתיבת השיחות", group: "records", shown: true },
  // EML-04, owner (817) ב: a customer answered an email by email (the bell only; the email forward has its own switches)
  { key: "email_reply", label: "לקוח ענה לאימייל", group: "records", shown: true },
  // TKT-01 / TKT-03: a ticket was given to me, or a ticket of my team is late for its target
  { key: "ticket", label: "פניות שירות: הועברה אליי פנייה או פנייה חרגה מהיעד", group: "records", shown: true },
  { key: "library_viewed", label: "לקוח פתח קישור ששלחתי מספריית התוכן", group: "records", shown: true },
  { key: "automation", label: "התראות מאוטומציות", group: "automations", shown: true },
  { key: "automation_failed", label: "אוטומציה נכשלה (למנהלים)", group: "automations", shown: true },
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]["key"];

export type NotificationGroup = (typeof NOTIFICATION_KINDS)[number]["group"];

export const NOTIFICATION_GROUPS: { key: NotificationGroup; label: string }[] = [
  { key: "records", label: "לידים ורשומות" },
  { key: "calendar", label: "משימות ופגישות" },
  { key: "money", label: "הצעות ותשלומים" },
  { key: "automations", label: "אוטומציות" },
];

/** The groups and kinds the settings screen shows; a group with nothing shown is left out. */
export function shownNotificationGroups() {
  return NOTIFICATION_GROUPS.map((group) => ({
    ...group,
    kinds: NOTIFICATION_KINDS.filter((kind) => kind.group === group.key && kind.shown),
  })).filter((group) => group.kinds.length > 0);
}

// per kind: in the bell and on the phone, in the bell only, or not at all
export type DeliveryChoice = "all" | "bell" | "off";

export type NotificationSettings = Record<NotificationKind, DeliveryChoice>;

export function isNotificationKind(value: string): value is NotificationKind {
  return NOTIFICATION_KINDS.some((k) => k.key === value);
}
