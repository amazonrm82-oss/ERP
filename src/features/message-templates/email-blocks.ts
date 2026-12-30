import { z } from "zod";

import { qrTargetUrlOk } from "@/features/qr-codes/target-url";

/**
 * CMP-05: the blocks of a marketing email template, an ordered list (1..30) of a heading, a text, a button (an https link by
 * the QR rule, no merge field in it) and a divider. The template's body IS the blocks' text (emailBlocksText = the database's
 * app.email_blocks_text, shared fixture tests/unit/fixtures/email-blocks.json), so every rule judging a body judges it as it
 * is. The HTML part of the email is drawn from the blocks (src/features/messaging/providers/resend.ts, emailBlocksHtml).
 */
export const EMAIL_BLOCKS_MAX = 30;
export const EMAIL_BLOCK_HEADING_MAX = 200;
export const EMAIL_BLOCK_TEXT_MAX = 1000;
export const EMAIL_BLOCK_LABEL_MAX = 60;
export const EMAIL_BLOCK_URL_MAX = 500;
export const EMAIL_BLOCK_DIVIDER = "———";

export type EmailBlock =
  | { type: "heading"; text: string }
  | { type: "text"; text: string }
  | { type: "button"; label: string; url: string }
  | { type: "divider" };

export type EmailBlockType = EmailBlock["type"];

export const EMAIL_BLOCK_LABELS: Record<EmailBlockType, string> = {
  heading: "כותרת",
  text: "טקסט",
  button: "כפתור",
  divider: "קו מפריד",
};

/** The blocks' text: each block's text, a button as its label and its link on the next line, joined by a blank line. */
export function emailBlocksText(blocks: readonly EmailBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "heading":
        case "text":
          return block.text;
        case "button":
          return `${block.label}\n${block.url}`;
        case "divider":
          return EMAIL_BLOCK_DIVIDER;
      }
    })
    .join("\n\n");
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROL_BUT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

const oneLine = (max: number) =>
  z
    .string()
    .refine((value) => value.trim().length >= 1 && value.trim().length <= max, "length")
    .refine((value) => !CONTROL.test(value), "control");

export const emailBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("heading"), text: oneLine(EMAIL_BLOCK_HEADING_MAX) }).strict(),
  z
    .object({
      type: z.literal("text"),
      text: z
        .string()
        .refine((value) => value.trim().length >= 1 && value.trim().length <= EMAIL_BLOCK_TEXT_MAX, "length")
        .refine((value) => !CONTROL_BUT_NEWLINE.test(value), "control"),
    })
    .strict(),
  z
    .object({
      type: z.literal("button"),
      label: oneLine(EMAIL_BLOCK_LABEL_MAX),
      url: z
        .string()
        .max(EMAIL_BLOCK_URL_MAX)
        .refine((url) => url.startsWith("https://") && !url.includes("{") && !url.includes("}") && qrTargetUrlOk(url), "url"),
    })
    .strict(),
  z.object({ type: z.literal("divider") }).strict(),
]);

export const emailBlocksSchema = z.array(emailBlockSchema).min(1).max(EMAIL_BLOCKS_MAX);

/** The blocks when they keep the rule, else null. */
export function parseEmailBlocks(value: unknown): EmailBlock[] | null {
  const parsed = emailBlocksSchema.safeParse(value);
  return parsed.success ? (parsed.data as EmailBlock[]) : null;
}

/** A starter template: a name, a subject and its blocks (DRAFT wording until the lawyer and the owner edit it). */
export type EmailStarter = { key: string; name: string; subject: string; blocks: EmailBlock[] };

export const EMAIL_STARTERS: readonly EmailStarter[] = [
  {
    key: "offer",
    name: "מבצע",
    subject: "מבצע מיוחד ל{שם פרטי}",
    blocks: [
      { type: "heading", text: "שלום {שם פרטי}, יש לנו מבצע בשבילך" },
      { type: "text", text: "רצינו לעדכן אותך על מבצע חדש ב{שם העסק}.\nכתבו כאן במה מדובר ועד מתי הוא בתוקף." },
      { type: "button", label: "לפרטים", url: "https://example.com" },
    ],
  },
  {
    key: "news",
    name: "עדכון וחדשות",
    subject: "מה חדש ב{שם העסק}",
    blocks: [
      { type: "heading", text: "מה חדש אצלנו" },
      { type: "text", text: "שלום {שם פרטי},\nכתבו כאן את העדכון החשוב הראשון." },
      { type: "divider" },
      { type: "text", text: "וכאן עדכון נוסף." },
    ],
  },
  {
    key: "event",
    name: "הזמנה לאירוע",
    subject: "{שם פרטי}, מוזמנים לאירוע שלנו",
    blocks: [
      { type: "heading", text: "מוזמנים!" },
      { type: "text", text: "שלום {שם פרטי},\nנשמח לראות אותך באירוע שלנו. כתבו כאן תאריך, שעה ומקום." },
      { type: "button", label: "להרשמה", url: "https://example.com" },
    ],
  },
];

/** The blank block of a type, for the editor's "add". */
export function blankBlock(type: EmailBlockType): EmailBlock {
  switch (type) {
    case "heading":
      return { type, text: "" };
    case "text":
      return { type, text: "" };
    case "button":
      return { type, label: "", url: "https://" };
    case "divider":
      return { type };
  }
}

/**
 * The editor's drag and drop: the list after the item at `from` is dropped into gap `gap` (0 = before the first item,
 * length = after the last). The same order as moving it up or down one step at a time; an index out of range changes
 * nothing.
 */
export function moveToGap<T>(items: readonly T[], from: number, gap: number): T[] {
  const next = [...items];
  if (!Number.isInteger(from) || !Number.isInteger(gap) || from < 0 || from >= items.length || gap < 0 || gap > items.length) return next;
  const to = gap > from ? gap - 1 : gap;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
