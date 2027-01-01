import Link from "next/link";

import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { customObjectRecordPath, newCustomObjectRecordPath } from "../paths";
import { customObjectsInPlan, listCustomObjectTypes, listLinkedCustomObjectRecords } from "../queries";
import { ObjectIcon } from "./object-icon";

type Props = { orgId: string; link: { contactId: string } | { dealId: string }; canAdd: boolean };

/**
 * FLD-13: the custom object records linked to a contact or a deal, grouped by type, with "add" per active type for whoever
 * may edit the record. Renders nothing while the business has no types and no linked records.
 */
export async function LinkedCustomObjectsCard({ orgId, link, canAdd }: Props) {
  const [types, records, inPlan] = await Promise.all([listCustomObjectTypes(orgId), listLinkedCustomObjectRecords(orgId, link), customObjectsInPlan(orgId)]);
  const addable = canAdd && inPlan ? types.filter((type) => type.isActive) : [];
  const shown = types.filter((type) => records.some((record) => record.typeId === type.id) || addable.some((item) => item.id === type.id));
  if (shown.length === 0) return null;
  const linkQuery = "contactId" in link ? { contactId: link.contactId } : { dealId: link.dealId };
  return (
    <Card aria-labelledby={`custom-objects-${"contactId" in link ? link.contactId : link.dealId}`}>
      <CardHeader id={`custom-objects-${"contactId" in link ? link.contactId : link.dealId}`} title="אובייקטים מותאמים" />
      <CardBody className="space-y-4">
        {shown.map((type) => {
          const mine = records.filter((record) => record.typeId === type.id);
          return (
            <section key={type.id} aria-label={type.plural} className="space-y-2">
              <h3 className="flex items-center gap-2 text-md font-medium">
                <ObjectIcon icon={type.icon} className="size-4 text-ink-soft" />
                <span className="break-words">{type.plural}</span>
              </h3>
              {mine.length > 0 ? (
                <ul className="space-y-1">
                  {mine.map((record) => (
                    <li key={record.id}>
                      <Link href={customObjectRecordPath(orgId, type.id, record.id)} className="break-words text-accent-strong hover:underline">
                        {record.title}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-soft">{`עוד לא קושרו ${type.plural}.`}</p>
              )}
              {addable.some((item) => item.id === type.id) ? (
                <ButtonLink href={newCustomObjectRecordPath(orgId, type.id, linkQuery)} variant="secondary" size="sm">
                  {`הוספת ${type.singular}`}
                </ButtonLink>
              ) : null}
            </section>
          );
        })}
      </CardBody>
    </Card>
  );
}
