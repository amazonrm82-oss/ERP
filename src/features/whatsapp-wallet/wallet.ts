// WA-06 (owner, 14 December 2026, answers (750) ב and (751) א): WhatsApp messages a business sends are paid from a prepaid
// wallet in agorot, at a price per Meta category the platform owner sets. Mirrors app.whatsapp_categories() and
// app.whatsapp_service_overdraft() (migration whatsapp_wallet; unit test whatsapp-wallet compares them).

export const WHATSAPP_CATEGORIES = ["marketing", "utility", "authentication", "service"] as const;
export type WhatsAppCategory = (typeof WHATSAPP_CATEGORIES)[number];

export const WHATSAPP_CATEGORY_LABELS: Record<WhatsAppCategory, string> = {
  marketing: "שיווק",
  utility: "עדכון שירות (למשל אישור הזמנה)",
  authentication: "קוד אימות",
  service: "מענה בשיחה שהלקוח פתח",
};

/** How far below 0 (agorot) a utility or service message may take the wallet; the next load covers it. */
export const WHATSAPP_SERVICE_OVERDRAFT = 500;

export const WHATSAPP_MOVEMENT_KINDS = ["grant", "purchase", "charge", "refund", "clear"] as const;
export type WhatsAppMovementKind = (typeof WHATSAPP_MOVEMENT_KINDS)[number];

export const WHATSAPP_MOVEMENT_LABELS: Record<WhatsAppMovementKind, string> = {
  grant: "טעינה",
  purchase: "טעינה בתשלום",
  charge: "שליחת הודעה",
  refund: "החזר לארנק: ההודעה לא נשלחה או לא נמסרה",
  clear: "איפוס הארנק",
};

export type WhatsAppUsage = { category: WhatsAppCategory; messages: number; amountAgorot: number; priceAgorot: number | null };
export type WhatsAppMovement = { kind: WhatsAppMovementKind; amountAgorot: number; balanceAfter: number; category: WhatsAppCategory | null; at: string };

export type WhatsAppWallet = {
  inPlan: boolean | null;
  balanceAgorot: number;
  loaded: boolean;
  lastLoadAgorot: number | null;
  lowAtAgorot: number | null;
  overdraftAgorot: number;
  usage: WhatsAppUsage[];
  packs: number[];
  movements: WhatsAppMovement[];
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const whole = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const isCategory = (v: unknown): v is WhatsAppCategory => typeof v === "string" && (WHATSAPP_CATEGORIES as readonly string[]).includes(v);
const isKind = (v: unknown): v is WhatsAppMovementKind => typeof v === "string" && (WHATSAPP_MOVEMENT_KINDS as readonly string[]).includes(v);

/** public.whatsapp_balance_summary's answer (or the platform read's), checked; null when not allowed or malformed. */
export function parseWhatsAppWallet(raw: unknown): WhatsAppWallet | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.allowed === false) return null;
  const balance = num(r.balance_agorot);
  if (balance === null) return null;
  const usage = Array.isArray(r.usage)
    ? r.usage.flatMap((u): WhatsAppUsage[] => {
        if (!u || typeof u !== "object") return [];
        const x = u as Record<string, unknown>;
        const messages = whole(x.messages);
        const amount = num(x.amount_agorot);
        if (!isCategory(x.category) || messages === null || amount === null) return [];
        return [{ category: x.category, messages, amountAgorot: amount, priceAgorot: num(x.price_agorot) }];
      })
    : [];
  const movements = Array.isArray(r.movements)
    ? r.movements.flatMap((m): WhatsAppMovement[] => {
        if (!m || typeof m !== "object") return [];
        const x = m as Record<string, unknown>;
        const amount = num(x.amount_agorot);
        const after = num(x.balance_after);
        if (!isKind(x.kind) || amount === null || after === null || typeof x.at !== "string") return [];
        return [{ kind: x.kind, amountAgorot: amount, balanceAfter: after, category: isCategory(x.category) ? x.category : null, at: x.at }];
      })
    : [];
  const packs = Array.isArray(r.packs) ? r.packs.flatMap((p) => (whole(p) !== null && (p as number) > 0 ? [p as number] : [])) : [];
  return {
    inPlan: typeof r.in_plan === "boolean" ? r.in_plan : null,
    balanceAgorot: balance,
    loaded: r.loaded === true,
    lastLoadAgorot: whole(r.last_load_agorot),
    lowAtAgorot: num(r.low_at_agorot),
    overdraftAgorot: whole(r.overdraft_agorot) ?? WHATSAPP_SERVICE_OVERDRAFT,
    usage,
    packs,
    movements,
  };
}

/** Whether the wallet's card is shown: the inbox is in the plan, or the wallet holds (or owes) something (review 5). */
export function showWhatsAppWallet(w: WhatsAppWallet): boolean {
  return w.inPlan === true || w.loaded || w.balanceAgorot !== 0;
}

/** An amount in agorot as shekels, with up to 4 decimals for a price per message (13.5 agorot = ₪0.135). */
export function shekelText(agorot: number): string {
  const value = Math.abs(agorot) / 100;
  const text = Number.isInteger(value) ? value.toLocaleString("he-IL") : value.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return `${agorot < 0 ? "-" : ""}₪${text}`;
}

/** The wallet in one line, plain Hebrew (DRAFT wording). */
export function whatsappWalletLine(w: WhatsAppWallet): string {
  if (!w.loaded) return "ארנק הודעות ה-WhatsApp של העסק עוד לא נטען. עד הטעינה הראשונה לא יישלחו מהמערכת הודעות WhatsApp בתשלום.";
  if (w.balanceAgorot < 0) return `הארנק במינוס: ${shekelText(Math.abs(w.balanceAgorot))}. הסכום יקוזז מהטעינה הבאה.`;
  if (w.balanceAgorot === 0) return `הארנק ריק. הודעות שיווק לא יישלחו עד הטעינה הבאה; הודעות שירות יוצאות עד ${shekelText(w.overdraftAgorot)} במינוס.`;
  return `בארנק ${shekelText(w.balanceAgorot)}.`;
}

/** What the wallet is, plain Hebrew (DRAFT wording). */
export const WHATSAPP_WALLET_TEXT =
  "הודעות WhatsApp שהעסק שולח מהמערכת משולמות מארנק שנטען מראש. המחיר תלוי בסוג ההודעה, לפי הסיווג של WhatsApp, ומופיע כאן. הטעינות מצטברות, והיתרה לא פגה כל עוד העסק פעיל. הודעות שהלקוחות שולחים לעסק לא עולות כסף.";

export const WHATSAPP_PRICE_NOTE = "המחירים לפני מע\"מ. סוג שאין לו מחיר לא נשלח.";
