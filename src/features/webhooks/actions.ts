"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { cleanWebhookName, readEvents } from "./model";
import { webhooksPath } from "./paths";
import { sealWebhookSecret, webhookSecretsReady } from "./secret-server";
import { newWebhookSecret } from "./signature";
import { normalizeWebhookUrl } from "./url";

// API-04 (owner (636) א): owners and admins of a writable business whose plan holds `api_access` add, change, switch and
// test a webhook; every value is judged again by the database's definers. The signing secret is made here, sealed with
// INT-02's key (the database keeps the envelope only) and shown once.

export type CreatedSecret = { secret: string };

const NO_KEY = "שמירת סודות לא מוגדרת עדיין במערכת, ולכן אי אפשר ליצור webhook. פנו לתמיכה.";

type Values = { name: string; url: string; events: string[] };

function readValues(formData: FormData): { ok: true; values: Values } | { ok: false; state: FormState<CreatedSecret> } {
  const name = cleanWebhookName(formData.get("name"));
  if (!name.ok) return { ok: false, state: fail(name.message, { fieldErrors: { name: name.message } }) };
  const url = normalizeWebhookUrl(String(formData.get("url") ?? ""));
  if (!url.ok) return { ok: false, state: fail(url.message, { fieldErrors: { url: url.message } }) };
  const events = readEvents(formData.getAll("events").map(String));
  if (!events) return { ok: false, state: fail("בחרו לפחות אירוע אחד.", { fieldErrors: { events: "בחרו לפחות אירוע אחד." } }) };
  return { ok: true, values: { name: name.value, url: url.url, events } };
}

export async function createWebhookAction(orgId: string, _prev: FormState<CreatedSecret>, formData: FormData): Promise<FormState<CreatedSecret>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = readValues(formData);
  if (!read.ok) return read.state;
  if (!webhookSecretsReady()) return fail(NO_KEY);
  const id = randomUUID();
  const secret = newWebhookSecret();
  let envelope: string;
  try {
    envelope = sealWebhookSecret(secret.plain, orgId, id);
  } catch {
    return fail(NO_KEY);
  }
  const { error } = await context.supabase.rpc("webhook_create", {
    p_org: orgId,
    p_id: id,
    p_name: read.values.name,
    p_url: read.values.url,
    p_events: read.values.events,
    p_secret_ciphertext: envelope,
    p_secret_hint: secret.hint,
  });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו להוסיף את הכתובת. נסו שוב."));
  revalidatePath(webhooksPath(orgId));
  return ok({ secret: secret.plain }, "הכתובת נוספה.");
}

export async function updateWebhookAction(orgId: string, webhookId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, webhookId);
  if (!context.ok) return context;
  const read = readValues(formData);
  if (!read.ok) return read.state as FormState;
  const { error } = await context.supabase.rpc("webhook_update", {
    p_org: orgId,
    p_webhook: webhookId,
    p_name: read.values.name,
    p_url: read.values.url,
    p_events: read.values.events,
  });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."));
  revalidatePath(webhooksPath(orgId));
  return ok(undefined, "נשמר.");
}

export async function setWebhookActiveAction(orgId: string, webhookId: string, active: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, webhookId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("webhook_set_active", { p_org: orgId, p_webhook: webhookId, p_active: active });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשנות את המצב. נסו שוב."));
  revalidatePath(webhooksPath(orgId));
  return ok();
}

export async function rotateWebhookSecretAction(orgId: string, webhookId: string): Promise<ActionResult<CreatedSecret>> {
  const context = await actionContext(orgId, webhookId);
  if (!context.ok) return context;
  if (!webhookSecretsReady()) return fail(NO_KEY);
  const secret = newWebhookSecret();
  let envelope: string;
  try {
    envelope = sealWebhookSecret(secret.plain, orgId, webhookId);
  } catch {
    return fail(NO_KEY);
  }
  const { error } = await context.supabase.rpc("webhook_secret_set", {
    p_org: orgId,
    p_webhook: webhookId,
    p_secret_ciphertext: envelope,
    p_secret_hint: secret.hint,
  });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו להחליף את הסוד. נסו שוב."));
  revalidatePath(webhooksPath(orgId));
  return ok({ secret: secret.plain });
}

export async function testWebhookAction(orgId: string, webhookId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, webhookId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("webhook_test", { p_org: orgId, p_webhook: webhookId });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשלוח בדיקה. נסו שוב."));
  revalidatePath(webhooksPath(orgId));
  return ok(undefined, "הבדיקה נשלחה. התוצאה תופיע ביומן בתוך דקה או שתיים.");
}

export async function deleteWebhookAction(orgId: string, webhookId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, webhookId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("webhooks").delete().eq("organization_id", orgId).eq("id", webhookId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(webhooksPath(orgId));
  return ok();
}
