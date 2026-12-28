import { z } from "zod";

import { SMS_SENDER_NAME_INVALID, smsSenderNameInput, smsSenderNameOk } from "@/features/messaging/sms-sender";

import { untilFromInput } from "./hours";

export const SENDING_HOURS_FIELD_NAMES = ["window_from", "window_until", "skip_rest_days"] as const;

const time = (missing: string) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    z.string({ error: missing }).regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, { error: "שעה בצורה 08:00." }),
  );

const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

/** MSG-06: the window of one day, whole minutes; "00:00" as the end is midnight; the end comes after the start. */
export const sendingHoursSchema = z
  .object({
    window_from: time("יש לבחור שעת התחלה."),
    window_until: time("יש לבחור שעת סיום.").transform(untilFromInput),
    skip_rest_days: z.preprocess((value) => value === "on" || value === "true", z.boolean()),
  })
  .refine((v) => minutes(v.window_until) > minutes(v.window_from), { path: ["window_until"], error: "שעת הסיום צריכה להיות אחרי שעת ההתחלה." });

export type SendingHoursInput = z.infer<typeof sendingHoursSchema>;

export const MESSAGE_CAP_FIELD_NAMES = ["monthly_cap_email", "monthly_cap_sms", "monthly_cap_whatsapp"] as const;

const CAP_RANGE = "בין 0 ל-10,000,000 הודעות.";

// empty = no cap of the business; else a whole number 0..10,000,000
const cap = z.preprocess(
  (value) => (typeof value === "string" ? (value.trim() === "" ? null : Number(value.trim().replaceAll(",", ""))) : null),
  z.number({ error: "מספר שלם של הודעות." }).int({ error: "מספר שלם של הודעות." }).min(0, { error: CAP_RANGE }).max(10_000_000, { error: CAP_RANGE }).nullable(),
);

/** MSG-05: the business's monthly cap of marketing messages per channel. */
export const messageCapsSchema = z.object({
  monthly_cap_email: cap,
  monthly_cap_sms: cap,
  monthly_cap_whatsapp: cap,
});

export type MessageCapsInput = z.infer<typeof messageCapsSchema>;

export const MEETING_MESSAGE_FIELD_NAMES = ["meeting_confirm", "meeting_remind_day", "meeting_remind_hour"] as const;

const checkbox = z.preprocess((value) => value === "on" || value === "true", z.boolean());

/** CAL-12: which meeting messages go to the customer (all off by default). */
export const meetingMessagesSchema = z.object({
  meeting_confirm: checkbox,
  meeting_remind_day: checkbox,
  meeting_remind_hour: checkbox,
});

export type MeetingMessagesInput = z.infer<typeof meetingMessagesSchema>;

export const EMAIL_TRACKING_FIELD_NAMES = ["email_tracking"] as const;

/** EML-06, owner (782) א: open and click counts of customer emails (off by default). */
export const emailTrackingSchema = z.object({ email_tracking: checkbox });

export const CAMPAIGN_CLICK_FIELD_NAMES = ["campaign_click_site", "campaign_click_links"] as const;

/** One link a line (empty lines dropped, spaces trimmed); the database judges each again (CMP-03, owner (1028) א). */
export const CAMPAIGN_CLICK_LINKS_MAX = 20;
export const campaignClickSchema = z.object({
  campaign_click_site: checkbox,
  campaign_click_links: z.preprocess(
    (value) =>
      typeof value === "string"
        ? value
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line !== "")
        : [],
    z
      .array(z.string().max(2048, { error: "קישור ארוך מדי." }).regex(/^https:\/\/[^\s<>"']+$/, { error: "כל קישור מתחיל ב-https://." }))
      .max(CAMPAIGN_CLICK_LINKS_MAX, { error: `אפשר לשמור עד ${CAMPAIGN_CLICK_LINKS_MAX} קישורים.` })
      .refine((links) => new Set(links).size === links.length, { error: "אותו קישור מופיע פעמיים." }),
  ),
});

export const SMS_SENDER_FIELD_NAMES = ["sms_sender_name"] as const;

/** SMS-01: the business's SMS sender name (empty = the platform account's default). */
export const smsSenderSchema = z.object({
  sms_sender_name: z.preprocess(
    (value) => (typeof value === "string" ? smsSenderNameInput(value) : ""),
    z
      .string()
      .transform((value) => (value === "" ? null : value))
      .refine((value) => value === null || smsSenderNameOk(value), { error: SMS_SENDER_NAME_INVALID }),
  ),
});

export type SmsSenderInput = z.infer<typeof smsSenderSchema>;

export const EMAIL_REPLY_FORWARD_FIELD_NAMES = ["email_reply_forward"] as const;

/** EML-04, owner (817) ב: customers' email replies also go to the rep's own mailbox (on by default). */
export const emailReplyForwardSchema = z.object({ email_reply_forward: checkbox });
