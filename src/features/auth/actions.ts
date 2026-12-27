"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { recordDeviceLabel } from "@/features/account/device-label-server";
import { recordSignInLater } from "@/features/account/sign-in-record-server";
import { carriedSource, isNewSignupAccount, LANDING_SOURCE_FIELD, SIGNUP_PARTNER_FIELD, SIGNUP_PLAN_FIELD, signupPartnerCode, signupPlanKey } from "@/features/landing/measure";
import { recordLandingEvent } from "@/features/landing/measure-server";
import { LEGAL_VERSION } from "@/features/legal/documents";
import { fail, invalid, formValues, type FormState } from "@/lib/action-result";
import { owesSecondStep, sessionCheck } from "@/lib/auth";
import { authErrorMessage } from "@/lib/errors";
import { paths, safeNextPath } from "@/lib/paths";
import { serverLog } from "@/lib/log-server";
import { siteOrigin } from "@/lib/site-origin";
import { forwardedMagicLink, forwardedResetPassword, forwardedSignIn, forwardedSignUp } from "@/lib/supabase/auth-forwarding-server";
import { createClient } from "@/lib/supabase/server";
import { pick } from "@/lib/validation";
import { validArg } from "@/lib/action-args";
import { z } from "zod";

import { isInvalidCredentials, recordLoginOutcome, reserveLoginAttempt } from "./login-guard-server";
import { padAuthAnswer } from "./answer-floor";
import { MAGIC_LINK_SENT, magicLinkRedirect } from "./magic-link";
import { forgotPasswordSchema, magicLinkSchema, newPasswordSchema, signInSchema, signUpSchema } from "./schema";
import { TURNSTILE_ACTIONS } from "./turnstile";
import { verifyTurnstile, verifyTurnstileToken } from "./turnstile-server";

/** The one answer for a wrong address or password, and for a locked one (never tells which, or whether the address exists). */
const WRONG_CREDENTIALS = authErrorMessage({ code: "invalid_credentials" });

export async function signInAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = signInSchema.safeParse(pick(formData, ["email", "password"]));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }

  // owner (275) א: Turnstile is checked by our server before any Auth call (with the secret key Auth skips its own CAPTCHA)
  const captcha = await verifyTurnstile(formData, TURNSTILE_ACTIONS.signIn);
  if (!captcha.ok) return fail(captcha.message, { values: formValues(formData) });

  // USR-13 (owner (364) א, (370) א): one try is reserved before Auth; a locked address or sender gets EXACTLY the
  // wrong-password answer, and Auth is not asked
  const reservation = await reserveLoginAttempt(parsed.data.email);
  if (reservation.locked) {
    return fail(WRONG_CREDENTIALS, { values: formValues(formData) });
  }

  // FXS-12: the user's address goes to Auth's rate limit (else the user's own client, as before)
  let answer: Awaited<ReturnType<typeof forwardedSignIn>>;
  try {
    answer = await forwardedSignIn(parsed.data);
  } catch (thrown) {
    // Auth was not reached or did not answer: the reserved try is given back
    await recordLoginOutcome(parsed.data.email, "release", reservation);
    throw thrown;
  }
  const { error } = answer;
  if (error) {
    // only Auth's own "wrong address or password" keeps the reserved try; a network error, a 5xx or a rate limit gives it back
    if (isInvalidCredentials(error)) {
      return fail(WRONG_CREDENTIALS, { values: formValues(formData) });
    }
    await recordLoginOutcome(parsed.data.email, "release", reservation);
    return fail(authErrorMessage(error, "לא הצלחנו לחבר אתכם. נסו שוב."), { values: formValues(formData) });
  }
  await recordLoginOutcome(parsed.data.email, "success", reservation);
  // USR-13: the new session's device name for the device list (never throws)
  await recordDeviceLabel();

  const next = safeNextPath(formData.get("next")?.toString());
  // a verified authenticator on the account: the code comes next (the sign-in is counted when the code is accepted)
  if (await owesSecondStep()) {
    redirect(`${paths.loginMfa}?next=${encodeURIComponent(next)}`);
  }
  // TRU-05: one sign-in counted after the answer (never throws, never waits)
  recordSignInLater();
  redirect(next);
}

/**
 * Sends a reset link. Owner (393) א: the page gets the same answer for every outcome (an existing or a missing address, a
 * rate limit, a send failure, a throw), after the same time floor; only one redacted log line (code and status, never the
 * address) tells what Auth really answered.
 */
export async function forgotPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = forgotPasswordSchema.safeParse(pick(formData, ["email"]));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }
  const captcha = await verifyTurnstile(formData, TURNSTILE_ACTIONS.forgotPassword);
  if (!captcha.ok) return fail(captcha.message, { values: formValues(formData) });
  const redirectTo = `${await siteOrigin()}/auth/callback?next=${encodeURIComponent(paths.resetPassword)}`;
  // USR-10 review: the answer takes the same time whether or not the address has an account (./answer-floor.ts)
  const started = performance.now();
  const outcome = await authOutcome(() => forwardedResetPassword(parsed.data.email, { redirectTo }));
  await logAuthOutcome("auth.reset_password", outcome);
  await padAuthAnswer(started);
  return { ok: true, message: `אם יש חשבון עם הכתובת ${parsed.data.email}, שלחנו אליה קישור לבחירת סיסמה חדשה.` };
}

type AuthOutcome = { code: string; status: string } | null;

/** Runs an Auth call whose answer the page never shows: null when it went well, else its code and status only (a throw too). */
async function authOutcome(call: () => Promise<{ error: { code?: string; status?: number } | null }>): Promise<AuthOutcome> {
  try {
    const { error } = await call();
    return error ? { code: error.code ?? "none", status: String(error.status ?? 0) } : null;
  } catch (thrown) {
    return { code: thrown instanceof Error ? thrown.name : "thrown", status: "0" };
  }
}

/** One line per failed call: the code and status only, never the address. A rate limit is a warning, a throw an error. Logged
 * before the time floor, so the floor absorbs it. */
async function logAuthOutcome(event: "auth.reset_password" | "auth.magic_link", outcome: AuthOutcome): Promise<void> {
  if (!outcome) return;
  const limited = outcome.code === "over_request_rate_limit" || outcome.code === "over_email_send_rate_limit" || outcome.status === "429";
  // a throw (status "0": missing configuration, Supabase unreachable) is an error, so a broken setup is never silent
  const level = outcome.status === "0" ? "error" : limited ? "warn" : "info";
  await serverLog(level, event, outcome);
}

/**
 * USR-10 (owner (389) ג): sends a one-time sign-in link to the email. zod first, then Turnstile (refused while Cloudflare cannot
 * be asked, like the reset email), then Auth through the FXS-12 forwarding client (owner (392) א: the user's address goes to
 * Auth's rate limit; without the key, a valid address, or when the gateway refuses the key, the user's own client as before).
 * No account is ever made here (`shouldCreateUser: false`, fixed inside forwardedMagicLink). Whatever Auth answers, the page
 * gets MAGIC_LINK_SENT, and only after the same floor of time (padAuthAnswer), so neither the text nor the time tells whether
 * the address has an account. The link returns through /auth/callback, so the session is an ordinary aal1 session: the
 * two-step code, the agreement and an invitation's `next` apply exactly as after a password sign-in. Rate: Turnstile and
 * Auth's own limits (no server-side counter: USR-13's guard serves the password sign-in only).
 */
export async function magicLinkAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = magicLinkSchema.safeParse(pick(formData, ["email"]));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }
  const captcha = await verifyTurnstile(formData, TURNSTILE_ACTIONS.magicLink);
  if (!captcha.ok) return fail(captcha.message, { values: formValues(formData) });
  const next = safeNextPath(formData.get("next")?.toString());
  const emailRedirectTo = magicLinkRedirect(await siteOrigin(), next);
  const started = performance.now();
  const outcome = await authOutcome(() => forwardedMagicLink(parsed.data.email, { emailRedirectTo }));
  await logAuthOutcome("auth.magic_link", outcome);
  await padAuthAnswer(started);
  return { ok: true, message: MAGIC_LINK_SENT };
}

/** New password for the signed-in user (after a reset link, or from the account page). */
export async function setPasswordAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = newPasswordSchema.safeParse({ password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    return fail(authErrorMessage(error, "לא הצלחנו לשמור את הסיסמה. נסו שוב."));
  }
  return { ok: true, message: "הסיסמה עודכנה." };
}

export async function signUpAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = signUpSchema.safeParse(pick(formData, ["full_name", "email", "password"]));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }

  // where to continue after confirming, e.g. an invitation link
  const next = safeNextPath(formData.get("next")?.toString());
  const callback = next === "/" ? "/auth/callback" : `/auth/callback?next=${encodeURIComponent(next)}`;

  const captcha = await verifyTurnstile(formData, TURNSTILE_ACTIONS.signUp);
  if (!captcha.ok) return fail(captcha.message, { values: formValues(formData) });

  // LND-14 / WEB-02: the source carried from the landing page and the plan of the price card (never for an invitation)
  const invited = next.startsWith("/invite/");
  const landingSource = invited ? null : carriedSource(formData.get(LANDING_SOURCE_FIELD));
  const signupPlan = invited ? null : signupPlanKey(formData.get(SIGNUP_PLAN_FIELD));
  // CHN-04: a partner's code from the partner's link (never for an invitation); judged again when the business is made
  const signupPartner = invited ? null : signupPartnerCode(formData.get(SIGNUP_PARTNER_FIELD));

  const { data, error } = await forwardedSignUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      // full_name is copied to profiles.full_name by the handle_new_user trigger;
      // terms_* record which version of the terms the user agreed to by signing up
      // WEB-02: the plan and the source ride in the person's own metadata to their first business (no cookie, nothing in the
      // confirmation link); public.create_organization honours the plan only while it is available, and folds the source again
      data: {
        full_name: parsed.data.full_name,
        terms_version: LEGAL_VERSION,
        terms_accepted_at: new Date().toISOString(),
        ...(signupPlan ? { signup_plan: signupPlan } : {}),
        ...(landingSource ? { signup_source: landingSource } : {}),
        ...(signupPartner ? { signup_partner: signupPartner } : {}),
      },
      emailRedirectTo: `${await siteOrigin()}${callback}`,
    },
  });
  if (error) {
    return fail(authErrorMessage(error, "לא הצלחנו ליצור את החשבון. נסו שוב."), { values: formValues(formData) });
  }

  // With email confirmation on, Supabase answers a sign-up for an address that
  // already has an account with a user that has no identities (and sends nothing).
  if (data.user && data.user.identities && data.user.identities.length === 0) {
    return fail("כבר קיים חשבון עם כתובת האימייל הזו. אפשר להתחבר.", { values: formValues(formData) });
  }

  // LND-14: a NEW account (made by Auth within the last minute, with an identity) for a visitor who came through the landing
  // page's sign-up button (the source it carried; an invitation never carries one). Counted before the email is confirmed.
  if (landingSource && isNewSignupAccount(data.user)) await recordLandingEvent("signup", landingSource, new Headers(await headers()));

  if (data.session) {
    // email confirmation is off: the user is already signed in (TRU-05: counted after the answer)
    recordSignInLater();
    redirect(next === "/" ? paths.onboarding : next);
  }

  return {
    ok: true,
    message: `שלחנו הודעת אימות אל ${parsed.data.email}. לחצו על הקישור שבה כדי להמשיך.`,
  };
}

const resendArgs = z.object({ email: z.email().max(254), next: z.string().max(500) });

/** Sends the confirmation email again, to the address just signed up with (FXU-05). */
export async function resendConfirmationAction(email: string, next: string, turnstileToken?: string | null): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!validArg(resendArgs, { email, next })) return fail("כתובת האימייל אינה תקינה.");
  // owner (275) א, (319) א: checked like sign-up, before the Auth call
  const captcha = await verifyTurnstileToken(turnstileToken, TURNSTILE_ACTIONS.resend);
  if (!captcha.ok) return fail(captcha.message);
  const target = safeNextPath(next);
  const callback = target === "/" ? "/auth/callback" : `/auth/callback?next=${encodeURIComponent(target)}`;
  const supabase = await createClient();
  const { error } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: `${await siteOrigin()}${callback}` } });
  if (error) {
    return fail(authErrorMessage(error, "לא הצלחנו לשלוח שוב. נסו בעוד דקה."));
  }
  return { ok: true };
}

export async function signOutAction(): Promise<void> {
  const supabase = await createClient();
  // "local": ends this browser's session only, other devices stay signed in
  await supabase.auth.signOut({ scope: "local" });
  redirect(paths.login);
}

export type RecoverResult = { ok: true; needsSetup: boolean } | { ok: false; message: string };

/**
 * Signs in with a backup code instead of the authenticator app: the database checks
 * the code and removes the lost authenticator. Every other device is signed out, in
 * case the password is what leaked. `needsSetup`: an organization requires two-step
 * verification, so a new authenticator must be set up right away.
 */
export async function recoverWithCodeAction(code: string): Promise<RecoverResult> {
  const session = await sessionCheck();
  if (!session.ok) return fail(session.message);
  if (typeof code !== "string" || code.replace(/[^0-9a-f]/gi, "").length !== 12) {
    return fail("קוד גיבוי הוא 12 תווים, למשל 1a2b-3c4d-5e6f.");
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mfa_recover", { p_code: code });
  if (error) return fail("לא הצלחנו לבדוק את הקוד. נסו שוב.");
  const result = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  if (result.ok !== true) {
    if (result.reason === "too_many") return fail("יותר מדי ניסיונות. נסו שוב בעוד רבע שעה.");
    if (result.reason === "no_factor") return fail("אימות דו-שלבי כבר לא פעיל בחשבון. רעננו את הדף.");
    return fail("הקוד לא נכון, או שכבר השתמשו בו.");
  }
  await supabase.auth.signOut({ scope: "others" });
  const { data: required, error: requiredError } = await supabase.rpc("mfa_required_orgs");
  // when unsure, send them to the set-up page, which checks again
  return { ok: true, needsSetup: Boolean(requiredError) || (Array.isArray(required) && required.length > 0) };
}

/**
 * TRU-05 (owner (604) ב): counts the sign-in that the accepted two-step code completed (/login/mfa), with the session that
 * is aal2 now; the database counts nothing for a session that still owes the code. Never throws, never waits.
 */
export async function countSignInAfterCodeAction(): Promise<void> {
  recordSignInLater();
}
