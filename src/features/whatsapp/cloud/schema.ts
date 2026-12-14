import { z } from "zod";

// WA-02: the connect form, as sent. The database checks the number id again (integration:phone_number_id).

export const phoneNumberIdField = z.string().trim().regex(/^[0-9]{1,40}$/, "מזהה מספר הטלפון הוא מספר, כפי שהוא מופיע ב-WhatsApp Manager.");
/** An access token is long plain text; it is encrypted on the server and never shown again. */
export const accessTokenField = z
  .string()
  .trim()
  .min(20, "יש להדביק את טוקן הגישה.")
  .max(4000, "הטוקן ארוך מדי.")
  .regex(/^[\x21-\x7e]+$/, "הטוקן מכיל תווים לא צפויים. העתיקו אותו שוב.");

export const connectNumberSchema = z.object({
  phone_number_id: phoneNumberIdField,
  waba_id: z.preprocess(
    (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null),
    z.string().regex(/^[0-9]{1,40}$/, "מזהה חשבון ה-WhatsApp העסקי הוא מספר.").nullable(),
  ),
  name: z.string().trim().min(1, "יש לתת שם, למשל שם הסניף או הקו.").max(120, "עד 120 תווים."),
  token: accessTokenField,
});

export const tokenSchema = z.object({ token: accessTokenField });
