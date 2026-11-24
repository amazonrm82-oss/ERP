// SMS-06 (owner, 18 November 2026): an SMS is charged by its segments. Mirrors app.sms_segments (migration sms_packs); both
// run tests/unit/fixtures/sms-segments.json. A text of GSM-7 characters only is 1 segment up to 160 septets (an extension
// character counts 2), else packed into parts of 153 septets; any other text is UCS-2: 1 segment up to 70 UTF-16 units,
// else packed into parts of 67 units. An empty text is 0. A long text is packed character by character (SMS-06 follow-up,
// BACKLOG wave 3 item 9): an extension character (its escape and itself) or a surrogate pair is never split between two
// parts, so it moves whole into the next part, as a phone and the provider split it.

/** GSM 03.38 basic set (without the escape), as the SQL writes it. */
export const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" + "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
/** GSM 03.38 extension table: each character takes 2 septets. */
export const GSM_EXTENSION = "\f^{}\\[~]|€";

const BASIC = new Set(Array.from(GSM_BASIC));
const EXTENSION = new Set(Array.from(GSM_EXTENSION));

export function smsSegments(text: string | null | undefined): number {
  if (!text) return 0;
  let septets = 0;
  let units = 0;
  let gsm = true;
  // the parts of a long text, packed greedily: how many, and how much the last one holds
  let gsmParts = 1;
  let gsmUsed = 0;
  let ucsParts = 1;
  let ucsUsed = 0;
  for (const char of text) {
    const unitCost = (char.codePointAt(0) ?? 0) > 0xffff ? 2 : 1;
    units += unitCost;
    if (ucsUsed + unitCost > 67) {
      ucsParts += 1;
      ucsUsed = unitCost;
    } else ucsUsed += unitCost;
    if (!gsm) continue;
    const septetCost = BASIC.has(char) ? 1 : EXTENSION.has(char) ? 2 : 0;
    if (septetCost === 0) {
      gsm = false;
      continue;
    }
    septets += septetCost;
    if (gsmUsed + septetCost > 153) {
      gsmParts += 1;
      gsmUsed = septetCost;
    } else gsmUsed += septetCost;
  }
  if (gsm) return septets <= 160 ? 1 : gsmParts;
  return units <= 70 ? 1 : ucsParts;
}
