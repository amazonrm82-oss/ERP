import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { getAllocationAccess, getMoneyState } from "@/features/allocations/queries";
import { documentStateChip } from "@/features/allocations/state";
import { ClearImportedButton, ClearRoundingButton } from "@/features/invoicing/components/document-sync";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, formatMoney, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";

import { documentOrigin } from "../details";
import { documentsPath } from "../paths";
import { getDocumentsAccess, listCompanyDocuments } from "../queries";
import { DOCUMENT_TYPE_LABELS } from "../schema";

/**
 * DOC-11 (owner (473) ג): the documents recorded on the company itself, mostly a provider's documents matched or assigned to
 * it. Read with the user's session (whoever reads the company sees them); shown while the plan has the `documents` key and
 * there is at least one. DOC-12 (owner (472) ג): an imported document carries "מיובא", and an owner or admin includes it
 * in debt here, as on the contact's card.
 */
export async function CompanyDocumentsCard({ orgId, companyId }: { orgId: string; companyId: string }) {
  const access = await getDocumentsAccess(orgId);
  if (!access.inPlan) return null;
  const [{ documents, names }, context, allocation] = await Promise.all([listCompanyDocuments(orgId, companyId), getOrgContext(orgId), getAllocationAccess(orgId)]);
  if (documents.length === 0) return null;
  const money = allocation.inPlan ? await getMoneyState(orgId, documents.map((d) => d.id), []) : null;
  const today = zoneDate(new Date(), context.org.timeZone);
  const mayInclude = context.canWrite && (context.role === "owner" || context.role === "admin");
  const titleId = `company-documents-${companyId}`;
  return (
    <Card aria-labelledby={titleId} className="print:hidden">
      <CardHeader id={titleId} title="מסמכים של החברה" />
      <CardBody className="p-0">
        <ul className="divide-y divide-line">
          {documents.map((doc) => {
            const state = money?.documents.get(doc.id);
            const chip = state ? documentStateChip(state) : null;
            const overdue = !doc.cancelled && !doc.imported && doc.dueDate !== null && doc.dueDate < today && state !== undefined && state.balance > 0;
            return (
              <li key={doc.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">
                    {DOCUMENT_TYPE_LABELS[doc.docType]}{" "}
                    <bdi dir="ltr" className="tabular-nums">
                      {doc.number}
                    </bdi>
                    {doc.cancelled ? (
                      <>
                        {" "}
                        <Badge tone="warning">בוטל</Badge>
                      </>
                    ) : chip ? (
                      <>
                        {" "}
                        <Badge tone={chip.tone}>{chip.label}</Badge>
                      </>
                    ) : null}
                    {overdue ? (
                      <>
                        {" "}
                        <Badge tone="danger">באיחור</Badge>
                      </>
                    ) : null}
                    {doc.imported ? (
                      <>
                        {" "}
                        <Badge tone="neutral">מיובא</Badge>
                      </>
                    ) : null}
                    {/* DOC-06, owner (480) ג: the provider's total differed from ours; the document carries the provider's */}
                    {doc.roundingReview ? (
                      <>
                        {" "}
                        <Badge tone="warning">הפרש עיגול לבדיקה</Badge>
                      </>
                    ) : null}
                  </p>
                  {doc.roundingReview ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                      <span>
                        הסכום אצל ספק החשבוניות שונה מהסכום שחישבה המערכת
                        {doc.roundingReview.expectedTotalAgorot !== null ? ` (${formatMoney(doc.roundingReview.expectedTotalAgorot)})` : ""}. המסמך נרשם לפי הספק.
                      </span>
                      {mayInclude ? <ClearRoundingButton orgId={orgId} documentId={doc.id} path={paths.company(orgId, companyId)} /> : null}
                    </div>
                  ) : null}
                  {doc.imported && !doc.cancelled && mayInclude ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                      <span>נקלט עם המסמכים הקודמים של הספק ולא נספר בחובות ובגבייה.</span>
                      <ClearImportedButton orgId={orgId} documentId={doc.id} path={paths.company(orgId, companyId)} />
                    </div>
                  ) : null}
                  <p className="text-sm text-ink-soft">
                    {formatDate(`${doc.docDate}T12:00:00Z`)}
                    {doc.createdBy && names.get(doc.createdBy) ? ` · נרשם על ידי ${names.get(doc.createdBy)}` : ""}
                    {` · ${documentOrigin(doc.provider)}`}
                    {doc.dueDate ? ` · לתשלום עד ${formatDate(`${doc.dueDate}T12:00:00Z`)}` : ""}
                  </p>
                </div>
                <span className={`font-medium whitespace-nowrap tabular-nums ${doc.cancelled ? "text-ink-soft line-through" : ""}`}>
                  <bdi dir="ltr">{formatMoney(doc.amountAgorot)}</bdi>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="border-t border-line px-4 py-2 text-sm">
          <Link href={documentsPath(orgId)} className="text-accent-strong underline-offset-4 hover:underline">
            לכל המסמכים
          </Link>
        </p>
      </CardBody>
    </Card>
  );
}
