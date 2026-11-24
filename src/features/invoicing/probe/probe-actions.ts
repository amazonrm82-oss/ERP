"use server";

// TEMP-DOC06-PROBE (owner (500) א): the platform owner's Morning sandbox probe. Remove after DOC-06 sandbox checks are
// verified. Order: the platform owner's session (aal2) is checked by the app and then by the database, which writes the
// start line to app.platform_log BEFORE the stored key is touched; only then does the server-only file run the probe with
// the business's stored key through the existing "בדיקת חיבור" claim (src/features/invoicing/test-server.ts); the end line
// keeps ids and outcome codes only.

import { platformReady } from "@/features/platform/queries";
import { sessionCheck } from "@/lib/auth";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

import { runMorningSandboxProbe } from "../test-server";

import { probeSandboxAllowed, type ProbeReport } from "./morning-probe";

export type ProbeState = null | { ok: false; message: string } | { ok: true; check: string; report: ProbeReport };

const REFUSED_TEXT: Record<string, string> = {
  not_sandbox: "הבדיקה רצה רק מול ה-sandbox של Morning: MORNING_API_BASE חייב להיות מוגדר לכתובת ה-sandbox.",
  refused_not_found: "העסק לא נמצא, או שאתם לא בעלים או מנהלי מערכת פעילים בו (הבדיקה משתמשת בתביעה של \"בדיקת חיבור\").",
  refused_read_only: "העסק במצב קריאה בלבד.",
  refused_feature: "מסמכים לא כלולים בחבילה של העסק.",
  refused_switched_off: "המתג invoice_provider_morning כבוי.",
  refused_not_connected: "העסק לא מחובר ל-Morning.",
  refused_no_secret: "אין לעסק מפתח שמור.",
  refused_rate: "יותר מדי בדיקות לעסק הזה ב-10 הדקות האחרונות. נסו שוב מאוחר יותר.",
  no_secret_key: "מפתח ההצפנה של השרת (PROVIDER_SECRETS_KEY) לא מוגדר.",
  account_mismatch: "המפתח השמור שייך לחשבון Morning אחר.",
  key_refused: "Morning לא אישר את המפתח השמור.",
  token_refused: "Morning לא אישר את המפתח השמור.",
};

export async function morningProbeAction(_prev: ProbeState, formData: FormData): Promise<ProbeState> {
  const session = await sessionCheck();
  if (!session.ok) return { ok: false, message: session.message };
  const me = await platformReady();
  if (!me || me.role !== "owner") return { ok: false, message: "רק בעלי הפלטפורמה, אחרי אימות דו-שלבי." };
  const org = String(formData.get("org") ?? "").trim().toLowerCase();
  if (!isUuid(org)) return { ok: false, message: "מזהה העסק אינו תקין." };
  if (!probeSandboxAllowed()) return { ok: false, message: REFUSED_TEXT.not_sandbox };

  // the database confirms the platform owner (aal2) and keeps the start line, before the key is touched
  const supabase = await createClient();
  const started = await supabase.rpc("platform_log_morning_probe", {
    p_org: org,
    p_phase: "start",
    p_result: null,
    p_client_id: null,
    p_document_ids: null,
    p_steps: null,
  });
  if (started.error) return { ok: false, message: "אין הרשאה, או שהאימות הדו-שלבי פג. התחברו מחדש ונסו שוב." };

  const outcome = await runMorningSandboxProbe(org, session.user.id);
  const steps = outcome.ok
    ? Object.fromEntries(outcome.report.steps.map((s) => [s.key, s.status === null ? s.outcome : `${s.outcome}:${s.status}`]))
    : null;
  const ended = await supabase.rpc("platform_log_morning_probe", {
    p_org: org,
    p_phase: "end",
    p_result: outcome.ok ? "done" : outcome.code.replace(/[^a-z_]/g, "_").slice(0, 40) || "error",
    p_client_id: outcome.ok ? outcome.report.clientId : null,
    p_document_ids: outcome.ok ? outcome.report.documentIds : null,
    p_steps: steps,
  });
  const logNote = ended.error ? " (שורת הסיום ביומן לא נכתבה)" : "";

  if (!outcome.ok) {
    const text = REFUSED_TEXT[outcome.code] ?? `הבדיקה לא רצה (קוד: ${outcome.code}).`;
    return { ok: false, message: `${text}${logNote}` };
  }
  return { ok: true, check: outcome.check.ok ? `המפתח השמור עבר את בדיקת החיבור.${logNote}` : `בדיקת החיבור נרשמה עם הקוד ${outcome.check.code}.${logNote}`, report: outcome.report };
}
