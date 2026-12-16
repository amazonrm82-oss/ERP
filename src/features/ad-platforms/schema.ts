import { z } from "zod";

import { accessTokenField } from "@/features/whatsapp/cloud/schema";

import { AD_EVENT_NAME, AD_TRIGGER_KINDS } from "./model";

// ADS-02 .. ADS-04: the forms, as sent. The database checks every value again.

export const connectAccountSchema = z
  .object({
    platform: z.enum(["meta", "google"]),
    account_id: z.string().trim().transform((v) => v.replace(/-/g, "")),
    name: z.string().trim().min(1, "יש לתת שם לחשבון.").max(120, "עד 120 תווים."),
    token: accessTokenField,
  })
  .superRefine((value, ctx) => {
    const ok = value.platform === "meta" ? /^[0-9]{1,40}$/.test(value.account_id) : /^[0-9]{10}$/.test(value.account_id);
    if (!ok) {
      ctx.addIssue({
        code: "custom",
        path: ["account_id"],
        message: value.platform === "meta" ? "מזהה חשבון המודעות הוא מספר (בלי act_)." : "מזהה הלקוח ב-Google Ads הוא 10 ספרות.",
      });
    }
  });

export const mappingSchema = z
  .object({
    platform: z.enum(["meta", "google"]),
    trigger_kind: z.enum(AD_TRIGGER_KINDS),
    target: z.string().trim().optional(),
    event_name: z.string().trim().regex(AD_EVENT_NAME, "שם האירוע באותיות לועזיות, ספרות, רווח, _ או -, עד 40 תווים."),
  })
  .superRefine((value, ctx) => {
    const needsTarget = value.trigger_kind === "lead_status" || value.trigger_kind === "deal_stage";
    if (needsTarget && !/^[0-9a-f-]{36}$/.test(value.target ?? "")) {
      ctx.addIssue({ code: "custom", path: ["target"], message: "בחרו סטטוס או שלב." });
    }
  });
