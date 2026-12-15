// WA-06 (owner (751) א): loading the WhatsApp wallet from the plan screen, through Mexuz's billing layer (the fake clearing
// provider until Grow). public.billing_whatsapp_pack_quote answers the price; public.billing_whatsapp_pack_begin queues it.

export type WhatsAppPackOffer =
  | { amount: number; ok: true; netAgorot: number; vatAgorot: number; vatRateBp: number; totalAgorot: number }
  | { amount: number; ok: false; refused: string };

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const CODE = /^[a-z_]+:[a-z_]+$/;

/** public.billing_whatsapp_pack_quote's answer, checked; null when not allowed or malformed. */
export function parseWhatsAppPackQuote(amount: number, raw: unknown): WhatsAppPackOffer | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.allowed !== true) return null;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { amount, ok: false, refused: r.refused } : null;
  const net = int(r.net_agorot);
  const vat = int(r.vat_agorot);
  const rate = int(r.vat_rate_bp);
  const total = int(r.total_agorot);
  if (int(r.amount_agorot) !== amount || net !== amount || vat === null || rate === null || total === null || total !== net + vat) return null;
  return { amount, ok: true, netAgorot: net, vatAgorot: vat, vatRateBp: rate, totalAgorot: total };
}

/** Why the owner cannot load now, in plain Hebrew (DRAFT wording); null when loading is open. */
export function whatsappPurchaseBlockedText(input: { providerReady: boolean; owner: boolean; hasMethod: boolean; packs: number[]; offers: WhatsAppPackOffer[] }): string | null {
  if (!input.providerReady) return "טעינה בתשלום מתוך המערכת עוד לא זמינה. כדי לטעון את הארנק, דברו איתנו:";
  if (!input.owner) return "את ארנק ה-WhatsApp טוענים הבעלים של העסק.";
  if (input.packs.length === 0) return "סכומי הטעינה עוד לא נקבעו. כדי לטעון את הארנק, דברו איתנו:";
  const refused = input.offers.find((o) => !o.ok);
  if (refused && !refused.ok) {
    if (refused.refused === "billing:cancel_scheduled") return "ביטול המנוי מתוכנן, ולכן אי אפשר לטעון עכשיו את ארנק ה-WhatsApp.";
    if (refused.refused === "billing:whatsapp_pack_closed") return "אפשר לטעון את הארנק רק כשהעסק פעיל. כדי לפתוח את העסק, שלמו קודם על המנוי.";
    if (refused.refused === "feature:whatsapp_inbox") return "WhatsApp אינו כלול בחבילה הנוכחית.";
    return "אי אפשר לטעון את הארנק כרגע.";
  }
  if (input.offers.length === 0) return "אי אפשר לטעון את הארנק כרגע. נסו שוב מאוחר יותר.";
  if (!input.hasMethod) return "כדי לטעון את הארנק, שמרו קודם אמצעי תשלום בחלק \"תשלום\" במסך הזה.";
  return null;
}
