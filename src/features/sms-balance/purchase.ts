// SMS-04 / BIL-13 (owner (510) א): buying an SMS pack from the plan screen, through Mexuz's billing layer (the fake clearing
// provider until Grow). public.billing_sms_pack_quote answers the price; public.billing_sms_pack_begin queues the charge.

import { SMS_PACKS } from "./packs";

export type SmsPackOffer =
  | { pack: number; ok: true; netAgorot: number; vatAgorot: number; vatRateBp: number; totalAgorot: number }
  | { pack: number; ok: false; refused: string };

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const CODE = /^[a-z_]+:[a-z_]+$/;

/** public.billing_sms_pack_quote's answer, checked; null when not allowed or malformed. */
export function parseSmsPackQuote(pack: number, raw: unknown): SmsPackOffer | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.allowed !== true) return null;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { pack, ok: false, refused: r.refused } : null;
  const net = int(r.net_agorot);
  const vat = int(r.vat_agorot);
  const rate = int(r.vat_rate_bp);
  const total = int(r.total_agorot);
  if (int(r.pack) !== pack || net === null || vat === null || rate === null || total === null || total !== net + vat) return null;
  return { pack, ok: true, netAgorot: net, vatAgorot: vat, vatRateBp: rate, totalAgorot: total };
}

/** The sizes sold (SMS_PACKS = app.sms_packs()). */
export const SMS_PACK_SIZES: readonly number[] = SMS_PACKS.map((p) => p.segments);

/** Why the owner cannot buy now, in plain Hebrew (DRAFT wording); null when buying is open. */
export function smsPurchaseBlockedText(input: { providerReady: boolean; owner: boolean; hasMethod: boolean; offers: SmsPackOffer[] }): string | null {
  if (!input.providerReady) return "רכישה מתוך המערכת עוד לא זמינה. כדי לרכוש חבילה, דברו איתנו:";
  if (!input.owner) return "את חבילות ה-SMS רוכשים הבעלים של העסק.";
  const refused = input.offers.find((o) => !o.ok);
  if (refused && !refused.ok) {
    if (refused.refused === "billing:cancel_scheduled") return "ביטול המנוי מתוכנן, ולכן אי אפשר לרכוש עכשיו חבילת SMS.";
    if (refused.refused === "billing:sms_pack_closed") return "אפשר לרכוש חבילת SMS רק כשהעסק פעיל. כדי לפתוח את העסק, שלמו קודם על המנוי.";
    if (refused.refused === "feature:sms") return "שליחת SMS אינה כלולה בחבילה הנוכחית.";
    return "אי אפשר לרכוש חבילת SMS כרגע.";
  }
  // a quote that could not be read (logged by getSmsPackOffers): no buy button
  if (input.offers.length === 0) return "אי אפשר לרכוש חבילת SMS כרגע. נסו שוב מאוחר יותר.";
  if (!input.hasMethod) return "כדי לרכוש חבילה, שמרו קודם אמצעי תשלום בחלק \"תשלום\" במסך הזה.";
  return null;
}
