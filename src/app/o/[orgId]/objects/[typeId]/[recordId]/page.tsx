import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { DetailList, Detail } from "@/components/detail-list";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { CustomFieldDetails } from "@/features/custom-fields/components/custom-field-details";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { customFieldOwner, type CustomValues } from "@/features/custom-fields/types";
import { CustomObjectRecordDelete } from "@/features/custom-objects/components/record-delete";
import { CustomObjectRecordForm } from "@/features/custom-objects/components/record-form";
import { customObjectListPath } from "@/features/custom-objects/paths";
import { logCustomObjectRecordView } from "@/features/custom-objects/log-server";
import { customObjectLinkNames, customObjectsInPlan, getCustomObjectRecord, getCustomObjectType } from "@/features/custom-objects/queries";
import { listMembers } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDateTime } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "רשומה" };

type Props = { params: Promise<{ orgId: string; typeId: string; recordId: string }> };

/** FLD-13: a record's card (its title, links and fields) and, for whoever may write, its edit form. RLS decides. */
export default async function CustomObjectRecordPage({ params }: Props) {
  const { orgId, typeId, recordId } = await params;
  if (!isUuid(typeId) || !isUuid(recordId)) notFound();
  const [context, type, record, inPlan, terms] = await Promise.all([
    getOrgContext(orgId),
    getCustomObjectType(orgId, typeId),
    getCustomObjectRecord(orgId, recordId),
    customObjectsInPlan(orgId),
    getOrgTerms(orgId),
  ]);
  if (!type || !record || record.typeId !== type.id) notFound();
  const [fields, names, members] = await Promise.all([
    listFieldDefinitions(orgId, customFieldOwner(type.id)),
    customObjectLinkNames(orgId, record),
    listMembers(orgId),
    logCustomObjectRecordView(orgId, record),
  ]);
  const owner = record.ownerId ? (members.find((member) => member.userId === record.ownerId)?.name ?? "") : null;
  const values = record.customFields as CustomValues;
  const canEdit = context.canWrite && inPlan;
  return (
    <>
      <PageHeader
        title={record.title}
        back={{ href: customObjectListPath(orgId, type.id), label: type.plural }}
        description={type.singular}
        actions={context.canWrite ? <CustomObjectRecordDelete orgId={orgId} typeId={type.id} recordId={record.id} singular={type.singular} /> : null}
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <Card aria-labelledby="custom-object-details-title">
          <CardHeader id="custom-object-details-title" title="פרטים" />
          <CardBody>
            <DetailList>
              <Detail
                label={terms.contact.singular}
                value={
                  record.contactId && names.contact !== null ? (
                    <Link href={paths.contact(orgId, record.contactId)} className="text-accent-strong hover:underline">
                      {names.contact || "ללא שם"}
                    </Link>
                  ) : null
                }
              />
              <Detail
                label={terms.deal.singular}
                value={
                  record.dealId && names.deal !== null ? (
                    <Link href={paths.deal(orgId, record.dealId)} className="text-accent-strong hover:underline">
                      {names.deal}
                    </Link>
                  ) : null
                }
              />
              <Detail label="אחראי" value={owner} />
              <CustomFieldDetails definitions={fields} values={values} />
              <Detail label="עודכן" value={formatDateTime(record.updatedAt)} />
            </DetailList>
          </CardBody>
        </Card>
        {canEdit ? (
          <Card aria-labelledby="custom-object-edit-title">
            <CardHeader id="custom-object-edit-title" title="עריכה" />
            <CardBody>
              <CustomObjectRecordForm
                orgId={orgId}
                typeId={type.id}
                singular={type.singular}
                fields={fields}
                contactLabel={terms.contact.singular}
                dealLabel={terms.deal.singular}
                contactThe={terms.contact.theSingular}
                dealThe={terms.deal.theSingular}
                record={{ id: record.id, title: record.title, customFields: values }}
                contact={record.contactId && names.contact !== null ? { id: record.contactId, label: names.contact || "ללא שם" } : null}
                deal={record.dealId && names.deal !== null ? { id: record.dealId, label: names.deal } : null}
              />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
