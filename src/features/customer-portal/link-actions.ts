"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { siteOrigin } from "@/lib/site-origin";

import { PORTAL_LINK_TOKEN, publicPortalPath } from "./public";

// PTL-02..PTL-04: the customer's portal link, with the user's session. The database decides who may (owners, admins and payment or document recorders, owner (954) ב, for a
// customer they read; making it needs the plan key and a writable business) and for which customer (a contact or a company,
// not in the recycle bin).

export type PortalCustomer = { kind: "contact" | "company"; id: string };

const CANNOT = "רק בעלים, מנהלי מערכת ומי שרושם תשלומים או מסמכים יוצרים ומבטלים קישור לאזור האישי של לקוח.";
const writeError = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));
const args = (orgId: string, customer: PortalCustomer) => ({
  p_org: orgId,
  p_contact: customer.kind === "contact" ? customer.id : null,
  p_company: customer.kind === "company" ? customer.id : null,
});
const pagePath = (orgId: string, customer: PortalCustomer) => (customer.kind === "contact" ? paths.contact(orgId, customer.id) : paths.company(orgId, customer.id));
const validKind = (customer: PortalCustomer) => customer.kind === "contact" || customer.kind === "company";

/** A new link (public.portal_link_create). The address is returned once: only its hash is kept; the previous link stops. */
export async function createPortalLinkAction(orgId: string, customer: PortalCustomer): Promise<ActionResult<{ url: string }>> {
  if (!validKind(customer)) return fail("הבקשה אינה תקינה.");
  const context = await actionContext(orgId, customer.id);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("portal_link_create", args(orgId, customer));
  if (error) return fail(writeError(error));
  if (typeof data !== "string" || !PORTAL_LINK_TOKEN.test(data)) return fail("לא הצלחנו ליצור קישור. נסו שוב.");
  revalidatePath(pagePath(orgId, customer));
  return ok({ url: `${await siteOrigin()}${publicPortalPath(data)}` });
}

/** Turns the customer's link off, with every item link it made; the page answers "not found" from now on. */
export async function revokePortalLinkAction(orgId: string, customer: PortalCustomer): Promise<ActionResult> {
  if (!validKind(customer)) return fail("הבקשה אינה תקינה.");
  const context = await actionContext(orgId, customer.id);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("portal_link_revoke", args(orgId, customer));
  if (error) return fail(writeError(error));
  revalidatePath(pagePath(orgId, customer));
  return ok();
}
