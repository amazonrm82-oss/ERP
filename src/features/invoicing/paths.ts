import { moneySubjectPath } from "@/features/payments/money-subject";
import { quotePath } from "@/features/quotes/paths";

/** The four sources a document is issued from (ISSUE_SOURCE_KINDS in issue.ts). */
type IssueSourceKind = "deal" | "contact" | "quote" | "order";

export const invoicingSettingsPath = (orgId: string) => `/o/${orgId}/settings/invoicing`;

/**
 * DOC-07: the issue page for one source (a deal, a contact, an accepted quote or a numbered order); DOC-18: `type` chooses
 * the document type when the page offers it (an automation's prepare_document task).
 */
export const issueDocumentPath = (orgId: string, kind: IssueSourceKind, id: string, type?: string) =>
  `/o/${orgId}/documents/issue?from=${kind}&id=${id}${type ? `&type=${encodeURIComponent(type)}` : ""}`;

/** DOC-07 (owner (398) א): one issue request, waiting for the background worker and then its document. */
export const issueRequestPath = (orgId: string, requestId: string, reused = false) =>
  `/o/${orgId}/documents/issue/${requestId}${reused ? "?reused=1" : ""}`;

/** DOC-14: the credit page of one document the provider issued. */
export const creditDocumentPath = (orgId: string, documentId: string) => `/o/${orgId}/documents/credit/${documentId}`;

/** Where the person returns after issuing: the source's own page, where the document card lists it. */
export function issueSourcePath(orgId: string, kind: IssueSourceKind, id: string): string {
  return kind === "quote" ? quotePath(orgId, id) : moneySubjectPath(orgId, { kind, id });
}

/** DOC-11: the documents the provider holds that wait for a person to assign them to a customer. */
export const invoiceInboxPath = (orgId: string) => `/o/${orgId}/documents/to-assign`;
