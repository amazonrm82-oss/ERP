import { documentsPath } from "@/features/documents/paths";
import { orderPath } from "@/features/orders/paths";
import { priceListPath } from "@/features/price-lists/paths";
import { quotePath } from "@/features/quotes/paths";
import { paths } from "@/lib/paths";

/** APR-02: the approvals waiting for me, and the ones I asked for. */
export const approvalsPath = (orgId: string) => `/o/${orgId}/approvals`;

/** APR-01: the business's approval rules (settings). */
export const approvalRulesPath = (orgId: string) => `/o/${orgId}/settings/approvals`;

/** What an approval request is about (owner (572) ב, (575) ב): a quote, an order draft, a deal's lines or a price list. */
export const SUBJECT_TYPES = ["quote", "order", "deal", "price_list"] as const;
// APR-01 credits (migration credit_approvals): a credit request is its own subject; it is asked from the credit's save, never
// through requestApprovalAction, so it is not in SUBJECT_TYPES
export type SubjectType = (typeof SUBJECT_TYPES)[number] | "credit";
/** The record a credit request's subject id names: its original document, else its deal, contact or company. */
export type CreditTarget = "document" | "deal" | "contact" | "company";
export type ApprovalSubject = { type: SubjectType; id: string; creditTarget?: CreditTarget | null };

/** The page of an approval's subject. */
export function subjectPath(orgId: string, subject: ApprovalSubject): string {
  if (subject.type === "order") return orderPath(orgId, subject.id);
  if (subject.type === "deal") return paths.deal(orgId, subject.id);
  if (subject.type === "price_list") return priceListPath(orgId, subject.id);
  if (subject.type === "credit") {
    if (subject.creditTarget === "deal") return paths.deal(orgId, subject.id);
    if (subject.creditTarget === "contact") return paths.contact(orgId, subject.id);
    if (subject.creditTarget === "company") return paths.company(orgId, subject.id);
    return documentsPath(orgId);
  }
  return quotePath(orgId, subject.id);
}
