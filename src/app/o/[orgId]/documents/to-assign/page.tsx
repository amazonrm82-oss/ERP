import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { documentsPath } from "@/features/documents/paths";
import { getDocumentsAccess } from "@/features/documents/queries";
import { DOCUMENT_TYPE_LABELS, isDocumentType } from "@/features/documents/schema";
import { InboxItemActions } from "@/features/invoicing/components/document-sync";
import { invoicingSettingsPath } from "@/features/invoicing/paths";
import { getInvoicingAccess } from "@/features/invoicing/queries";
import { inboxCustomerLine } from "@/features/invoicing/sync";
import { getInboxItems } from "@/features/invoicing/sync-queries";
import { formatDate, formatMoney } from "@/lib/format";

export const metadata: Metadata = { title: "מסמכים לשיוך" };

type Props = { params: Promise<{ orgId: string }> };

// DOC-11: documents issued directly at the invoice provider that the sync could not match to one customer. Whoever records
// documents (owner (475) א, app.invoice_inbox_reader) assigns each one to a contact (it is then recorded there) or removes it
// from the list with a reason. Hidden unless this deployment offers a provider and the plan holds `documents`.
export default async function DocumentsToAssignPage({ params }: Props) {
  const { orgId } = await params;
  const [access, documents] = await Promise.all([getInvoicingAccess(orgId), getDocumentsAccess(orgId)]);
  if (!access.offered || !access.inPlan || !documents.canRecord) notFound();
  const items = await getInboxItems(orgId);
  return (
    <div className="space-y-5">
      <PageHeader title="מסמכים לשיוך" />
      <p className="text-sm text-ink-soft">
        מסמכים שהופקו ישירות אצל ספק החשבוניות ולא הצלחנו לשייך לאיש קשר אחד או לחברה אחת לפי מספר עוסק, אימייל או טלפון. בחרו לכל מסמך את איש הקשר שלו, והמסמך יירשם אצלו.{" "}
        <Link href={documentsPath(orgId)} className="text-accent-strong underline-offset-4 hover:underline">
          לכל המסמכים
        </Link>
      </p>
      {items.length === 0 ? (
        <EmptyState title="אין מסמכים שמחכים לשיוך" description="מסמכים חדשים מהספק נקלטים מעצמם פעם בשעה." />
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const customer = inboxCustomerLine(item);
            return (
              <li key={item.id}>
                <Card>
                  <CardBody className="space-y-3 text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium">
                        {isDocumentType(item.docType) ? DOCUMENT_TYPE_LABELS[item.docType] : "מסמך"} {item.number}
                      </span>
                      <span className="text-ink-soft">
                        {formatDate(item.date)}, {formatMoney(item.amountAgorot)}
                      </span>
                    </div>
                    <p className="text-ink-soft">{customer === "" ? "הספק לא מסר פרטי לקוח." : `אצל הספק: ${customer}`}</p>
                    <InboxItemActions orgId={orgId} itemId={item.id} />
                  </CardBody>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-sm text-ink-soft">
        פרטי הלקוח שהספק מסר נשמרים כאן רק כדי לזהות אותו, עד שהמסמך משויך או מוסר מהרשימה, או כשאיש קשר עם אותם פרטים נמחק לצמיתות. פעם ב-30 יום בעלים ומנהלי מערכת מקבלים תזכורת על מסמכים שמחכים.{" "}
        <Link href={invoicingSettingsPath(orgId)} className="text-accent-strong underline-offset-4 hover:underline">
          הגדרות ספק החשבוניות
        </Link>
      </p>
    </div>
  );
}
