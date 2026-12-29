import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/database.types";
import { dbErrorMessage } from "@/lib/errors";

// APR-01 credits (owner (570); migration credit_approvals): a manager's or member's credit invoice that a credit_amount rule
// binds is refused with hint approval:credit_required, and the DETAIL carries the person's own credit (status, the amount
// before VAT (owner (1060) ב), the
// original or the customer). The save action then asks for the approval itself (lead's choice: one step for the person;
// asking is harmless, rate limited, and the approvers are told), and answers what happened.

type DbError = { code?: string; message?: string; hint?: string; details?: string; detail?: string };

const detailSchema = z.object({
  status: z.string(),
  amount_agorot: z.number().int().positive(),
  document_id: z.string().uuid().nullable(),
  deal_id: z.string().uuid().nullable(),
  contact_id: z.string().uuid().nullable(),
  company_id: z.string().uuid().nullable(),
});

/** Whether the database refused a credit for want of an approval. */
export function isCreditApprovalRefusal(error: DbError): boolean {
  return error.code === "P0001" && error.hint === "approval:credit_required";
}

/** The message to show after a credit_required refusal: asks for the approval when none waits, and says so. */
export async function askCreditApproval(supabase: SupabaseClient<Database>, orgId: string, error: DbError): Promise<string> {
  let detail: z.infer<typeof detailSchema> | null = null;
  try {
    const parsed = detailSchema.safeParse(JSON.parse(error.details ?? error.detail ?? ""));
    detail = parsed.success ? parsed.data : null;
  } catch {
    detail = null;
  }
  if (!detail) return dbErrorMessage(error);
  if (detail.status === "pending") return "הזיכוי הזה צריך אישור, ובקשת אישור כבר נשלחה. אחרי האישור הפיקו אותו שוב באותו סכום.";
  const { data, error: askError } = await supabase.rpc("approval_request_credit", {
    p_org: orgId,
    p_document: detail.document_id,
    p_deal: detail.deal_id,
    p_contact: detail.contact_id,
    p_company: detail.company_id,
    p_amount: detail.amount_agorot,
    p_note: null,
  });
  if (askError) return `הזיכוי הזה צריך אישור. ${dbErrorMessage(askError, "לא הצלחנו לשלוח בקשת אישור. נסו שוב.")}`;
  const status = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).status : null;
  if (status === "pending") {
    return detail.status === "declined"
      ? "הבקשה הקודמת לזיכוי הזה נדחתה, ולכן נשלחה בקשת אישור חדשה. אחרי האישור הפיקו את הזיכוי שוב באותו סכום."
      : "הזיכוי הזה צריך אישור, ולכן נשלחה בקשת אישור. אחרי האישור הפיקו את הזיכוי שוב באותו סכום.";
  }
  return "יש אישור לזיכוי הזה. נסו להפיק אותו שוב.";
}
