import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { customFieldOwner } from "@/features/custom-fields/types";
import { CustomObjectRecordForm } from "@/features/custom-objects/components/record-form";
import { customObjectListPath } from "@/features/custom-objects/paths";
import { customObjectLinkNames, customObjectsInPlan, getCustomObjectType } from "@/features/custom-objects/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { isUuid } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "רשומה חדשה" };

type Props = {
  params: Promise<{ orgId: string; typeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** FLD-13: a new record of a type, optionally linked to the contact or deal it was opened from (?contact=, ?deal=). */
export default async function NewCustomObjectRecordPage({ params, searchParams }: Props) {
  const { orgId, typeId } = await params;
  if (!isUuid(typeId)) notFound();
  const query = await searchParams;
  const contactId = isUuid(firstParam(query.contact)) ? firstParam(query.contact) : null;
  const dealId = isUuid(firstParam(query.deal)) ? firstParam(query.deal) : null;
  const [context, type, inPlan, terms] = await Promise.all([getOrgContext(orgId), getCustomObjectType(orgId, typeId), customObjectsInPlan(orgId), getOrgTerms(orgId)]);
  if (!type) notFound();
  const back = { href: customObjectListPath(orgId, type.id), label: type.plural };
  if (!context.canWrite || !inPlan || !type.isActive) {
    return (
      <>
        <PageHeader title={`${type.singular} חדש`} back={back} />
        <Card>
          <CardBody>
            <p>{!inPlan ? "אובייקטים מותאמים אינם כלולים בחבילה של העסק." : !type.isActive ? "הסוג הזה כבוי, ולכן אי אפשר להוסיף לו רשומות." : "אין לכם הרשאה להוסיף רשומות."}</p>
          </CardBody>
        </Card>
      </>
    );
  }
  const [fields, names] = await Promise.all([listFieldDefinitions(orgId, customFieldOwner(type.id)), customObjectLinkNames(orgId, { contactId, dealId })]);
  return (
    <>
      <PageHeader title={`הוספת ${type.singular}`} back={back} />
      <Card>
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
            contact={contactId && names.contact !== null ? { id: contactId, label: names.contact } : null}
            deal={dealId && names.deal !== null ? { id: dealId, label: names.deal } : null}
          />
        </CardBody>
      </Card>
    </>
  );
}
