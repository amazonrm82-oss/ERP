"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { cleanKeyName, expiryFor, readObjects } from "./model";
import { apiKeysPath } from "./paths";

// API-01: owners and admins of a writable business whose plan holds `api_access` make a key (public.api_key_create judges
// every value again and answers the token once); owners, admins and the key's own member revoke it (no plan key needed).

const made = z.object({ id: z.string(), token: z.string().startsWith("mxz_live_"), prefix: z.string() });
const revoked = z.object({ ok: z.literal(true), already: z.boolean() });

export type CreatedKey = { id: string; token: string; prefix: string };

export async function createApiKeyAction(orgId: string, _prev: FormState<CreatedKey>, formData: FormData): Promise<FormState<CreatedKey>> {
  // owner question 639 is open: a key is the caller's own (api_key_create refuses anyone else)
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const userId = context.user.id;
  const name = cleanKeyName(formData.get("name"));
  if (!name.ok) return fail(name.message, { fieldErrors: { name: name.message } });
  const objects = readObjects(formData.getAll("objects").map(String));
  if (!objects) return fail("בחרו לפחות סוג רשומה אחד שהמפתח יוכל לגשת אליו.", { fieldErrors: { objects: "בחרו לפחות סוג רשומה אחד." } });
  const access = String(formData.get("access") ?? "");
  if (access !== "read" && access !== "write") return fail("בחרו קריאה בלבד או קריאה וכתיבה.");
  const expiresAt = expiryFor(String(formData.get("expires") ?? ""));
  if (expiresAt === undefined) return fail("בחרו תוקף מהרשימה.");
  const { data, error } = await context.supabase.rpc("api_key_create", {
    p_org: orgId,
    p_user: userId,
    p_name: name.value,
    p_read_only: access === "read",
    p_objects: objects,
    p_expires_at: expiresAt,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו ליצור את המפתח. נסו שוב."));
  const parsed = made.safeParse(data);
  if (!parsed.success) return fail("לא הצלחנו ליצור את המפתח. נסו שוב.");
  revalidatePath(apiKeysPath(orgId));
  return ok({ id: parsed.data.id, token: parsed.data.token, prefix: parsed.data.prefix }, "המפתח נוצר.");
}

export async function revokeApiKeyAction(orgId: string, keyId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, keyId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("api_key_revoke", { p_org: orgId, p_key: keyId });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לבטל את המפתח. נסו שוב."));
  if (!revoked.safeParse(data).success) return fail("לא הצלחנו לבטל את המפתח. נסו שוב.");
  revalidatePath(apiKeysPath(orgId));
  return ok();
}
