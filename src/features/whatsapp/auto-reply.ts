/**
 * WA-07 (owner (1025) א): the automatic WhatsApp reply outside working hours and its short routing menu.
 * Mirrors app.whatsapp_auto_reply_default() and app.whatsapp_auto_reply_message() (test 609 compares them).
 */

/** DRAFT wording until the lawyer and the owner approve it. */
export const AUTO_REPLY_DEFAULT_TEXT = "תודה על פנייתכם. קיבלנו את ההודעה ונחזור אליכם בשעות הפעילות של העסק.";
/** HEB-07: the DRAFT default for an English customer (a business-typed text is sent as typed). */
export const AUTO_REPLY_DEFAULT_TEXT_EN = "Thank you for contacting us. We received your message and will get back to you during business hours.";

export const AUTO_REPLY_TEXT_MAX = 1000;
export const AUTO_REPLY_MENU_MAX = 5;
export const AUTO_REPLY_LABEL_MAX = 40;
export const AUTO_REPLY_MENU_HEADER = "לבחירת נושא, השיבו במספר:";
export const AUTO_REPLY_MENU_HEADER_EN = "To choose a topic, reply with a number:";

export type AutoReplyLocale = "he" | "en";

export type AutoReplyOption = { label: string; team_id?: string; user_id?: string };

/** PostgreSQL's btrim(x): spaces only, never line breaks. */
const trimSpaces = (value: string) => value.replace(/^ +| +$/g, "");

/**
 * The message as the customer gets it: the text (or the default in the customer's language), then the numbered menu framed in
 * that language; the labels stay as typed.
 */
export function autoReplyMessage(text: string | null | undefined, menu: readonly AutoReplyOption[], locale: AutoReplyLocale = "he"): string {
  const english = locale === "en";
  const body = trimSpaces(trimSpaces(text ?? "") || (english ? AUTO_REPLY_DEFAULT_TEXT_EN : AUTO_REPLY_DEFAULT_TEXT));
  if (menu.length === 0) return body;
  const lines = menu.map((option, i) => `\n${i + 1}. ${trimSpaces(option.label)}`).join("");
  return `${body}\n\n${english ? AUTO_REPLY_MENU_HEADER_EN : AUTO_REPLY_MENU_HEADER}${lines}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A menu option's target as the form sends it: "team:<id>" or "user:<id>". */
export function autoReplyTarget(option: AutoReplyOption): string {
  return option.team_id ? `team:${option.team_id}` : option.user_id ? `user:${option.user_id}` : "";
}

export type AutoReplyValues = {
  whatsapp_auto_reply: boolean;
  whatsapp_auto_reply_text: string | null;
  whatsapp_auto_reply_menu: AutoReplyOption[];
};

/**
 * The settings form's fields (enabled, text, option_label_<n>, option_target_<n> for n = 0..4) as the database columns, or
 * an error in Hebrew. A row with neither a label nor a target is skipped; the database judges the rest again.
 */
export function parseAutoReplyForm(get: (name: string) => string | null): { ok: true; values: AutoReplyValues } | { ok: false; message: string } {
  const text = trimSpaces(get("text") ?? "").replace(/\r\n/g, "\n");
  if (text.length > AUTO_REPLY_TEXT_MAX) return { ok: false, message: "התשובה ארוכה מ-1,000 תווים." };
  const menu: AutoReplyOption[] = [];
  for (let n = 0; n < AUTO_REPLY_MENU_MAX; n += 1) {
    const label = trimSpaces(get(`option_label_${n}`) ?? "");
    const target = get(`option_target_${n}`) ?? "";
    if (!label && !target) continue;
    if (!label || label.length > AUTO_REPLY_LABEL_MAX) return { ok: false, message: "לכל אפשרות בתפריט צריך שם של עד 40 תווים." };
    const [kind, id] = target.split(":");
    if (!id || !UUID.test(id) || (kind !== "team" && kind !== "user")) {
      return { ok: false, message: "בחרו לכל אפשרות בתפריט צוות או איש צוות." };
    }
    menu.push(kind === "team" ? { label, team_id: id } : { label, user_id: id });
  }
  return {
    ok: true,
    values: { whatsapp_auto_reply: get("enabled") === "on", whatsapp_auto_reply_text: text || null, whatsapp_auto_reply_menu: menu },
  };
}

/** The stored menu read back (anything of another shape is left out). */
export function readAutoReplyMenu(value: unknown): AutoReplyOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): AutoReplyOption[] => {
    if (!item || typeof item !== "object") return [];
    const o = item as Record<string, unknown>;
    if (typeof o.label !== "string") return [];
    if (typeof o.team_id === "string") return [{ label: o.label, team_id: o.team_id }];
    if (typeof o.user_id === "string") return [{ label: o.label, user_id: o.user_id }];
    return [];
  });
}
