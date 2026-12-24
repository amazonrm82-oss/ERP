import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { cardScanRoleAllows, type BusinessContacts, type CardScanKind } from "./card-scan-ai";
import { getAiAvailability, getAiEnabled } from "./queries";

/**
 * BIZ-06: whether the new-lead and new-contact pages offer "סריקת כרטיס": AI is on in the business and open on the
 * platform ((714) ב). A failed read hides the button (one redacted line); the database refuses a credit anyway.
 */
export async function cardScanOffered(orgId: string): Promise<boolean> {
  try {
    if (!(await getAiEnabled(orgId))) return false;
    return (await getAiAvailability()).inForce;
  } catch {
    await serverLog("warn", "ai.card_scan_offer_failed", { org_id: orgId });
    return false;
  }
}

/**
 * BIZ-06 (review L3): PRM-03's create scope of the person's custom role for this kind, read with their own session (their
 * membership row and the business's custom roles, which members read), judged by cardScanRoleAllows. Null when it cannot
 * be read: the scan is then refused before any credit is taken.
 */
export async function cardScanCreateAllowed(orgId: string, userId: string, kind: CardScanKind): Promise<boolean | null> {
  const supabase = await createClient();
  const membership = await supabase.from("memberships").select("role, custom_role_id").eq("organization_id", orgId).eq("user_id", userId).maybeSingle();
  if (membership.error || !membership.data) return null;
  const { role, custom_role_id: customRoleId } = membership.data;
  if (role === "owner" || role === "admin" || !customRoleId) return true;
  const custom = await supabase.from("custom_roles").select("scopes").eq("organization_id", orgId).eq("id", customRoleId).maybeSingle();
  if (custom.error || !custom.data) return null;
  return cardScanRoleAllows(role, customRoleId, custom.data.scopes, kind);
}

/**
 * Review fix 1: the business's own phone, email and website (organizations.phone / website, the document details' phone and
 * email), read with the person's own session, so a scan never proposes them as the customer's. Null when a read fails: the
 * scan then goes on without this filter (the person still ticks every value; one redacted line).
 */
export async function cardScanBusinessContacts(orgId: string): Promise<BusinessContacts | null> {
  const supabase = await createClient();
  const [org, details] = await Promise.all([
    supabase.from("organizations").select("phone, website").eq("id", orgId).maybeSingle(),
    supabase.from("org_document_settings").select("phone, email").eq("organization_id", orgId).maybeSingle(),
  ]);
  if (org.error || details.error) {
    await serverLog("warn", "ai.card_scan_business_read_failed", { org_id: orgId });
    return null;
  }
  return {
    phones: [org.data?.phone ?? null, details.data?.phone ?? null],
    email: details.data?.email ?? null,
    website: org.data?.website ?? null,
  };
}
