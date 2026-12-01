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
export type SubjectType = (typeof SUBJECT_TYPES)[number];
export type ApprovalSubject = { type: SubjectType; id: string };

/** The page of an approval's subject. */
export function subjectPath(orgId: string, subject: ApprovalSubject): string {
  if (subject.type === "order") return orderPath(orgId, subject.id);
  if (subject.type === "deal") return paths.deal(orgId, subject.id);
  if (subject.type === "price_list") return priceListPath(orgId, subject.id);
  return quotePath(orgId, subject.id);
}
