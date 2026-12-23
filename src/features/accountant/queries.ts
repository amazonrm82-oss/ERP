import "server-only";

import type { AccountantAccessRow } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  inviteEmailStatusSchema,
  parseAccountantCustomers,
  parseAccountantDocuments,
  parseAccountantHome,
  parseAccountantPayments,
  type AccountantCustomers,
  type AccountantDocuments,
  type AccountantHome,
  type AccountantPayments,
  type InviteEmailStatus,
} from "./model";

// CHN-03: every read goes through the accountant_* definer functions with the person's own session; each checks the live
// grant, an aal2 session, the business's state and the plan key, and logs the read in the business's audit log.

/** Invitations to the person's sign-in email and the businesses they hold a grant in; a failed read = nothing. */
export async function getAccountantHome(): Promise<AccountantHome> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("accountant_home");
  if (error) return { invitations: [], businesses: [] };
  const parsed = (() => {
    try {
      return parseAccountantHome(data);
    } catch {
      return null;
    }
  })();
  return parsed ?? { invitations: [], businesses: [] };
}

export async function getAccountantDocuments(orgId: string, period: { from: string; to: string }, options: { limit?: number; exported?: boolean } = {}): Promise<AccountantDocuments> {
  const supabase = await createClient();
  const data = must(
    await supabase.rpc("accountant_documents", { p_org: orgId, p_from: period.from, p_to: period.to, p_limit: options.limit ?? 500, p_export: options.exported ?? false }),
    "accountant documents",
  );
  return parseAccountantDocuments(data);
}

export async function getAccountantPayments(orgId: string, period: { from: string; to: string }, options: { limit?: number; exported?: boolean } = {}): Promise<AccountantPayments> {
  const supabase = await createClient();
  const data = must(
    await supabase.rpc("accountant_payments", { p_org: orgId, p_from: period.from, p_to: period.to, p_limit: options.limit ?? 500, p_export: options.exported ?? false }),
    "accountant payments",
  );
  return parseAccountantPayments(data);
}

export async function getAccountantCustomers(orgId: string): Promise<AccountantCustomers> {
  const supabase = await createClient();
  return parseAccountantCustomers(must(await supabase.rpc("accountant_customers", { p_org: orgId }), "accountant customers"));
}

export async function getAccountantLedger(
  orgId: string,
  customer: { kind: "company" | "contact"; id: string },
  period: { from: string; to: string },
  exported = false,
): Promise<unknown> {
  const supabase = await createClient();
  return must(
    await supabase.rpc("accountant_ledger", {
      p_org: orgId,
      p_contact: customer.kind === "contact" ? customer.id : null,
      p_company: customer.kind === "company" ? customer.id : null,
      p_from: period.from,
      p_to: period.to,
      p_export: exported,
    }),
    "accountant ledger",
  );
}

/** The business's accountant grants, newest first (owners and admins read them under RLS). */
export async function listAccountantGrants(orgId: string): Promise<AccountantAccessRow[]> {
  const supabase = await createClient();
  return must(
    await supabase
      .from("accountant_access")
      .select("*")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .limit(20),
    "accountant grants",
  );
}

/** CHN-03 (owner (829) ב): the invitation email's state per pending grant (owners and admins; [] for anyone else). */
export async function getAccountantInviteEmailStatus(orgId: string): Promise<InviteEmailStatus[]> {
  const supabase = await createClient();
  return inviteEmailStatusSchema.parse(must(await supabase.rpc("accountant_invite_email_status", { p_org: orgId }), "accountant invite email status"));
}
