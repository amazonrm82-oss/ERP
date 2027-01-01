import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ObjectIcon } from "@/features/custom-objects/components/object-icon";
import { CustomObjectTypeActions } from "@/features/custom-objects/components/type-actions";
import { CustomObjectTypeForm } from "@/features/custom-objects/components/type-form";
import { customObjectFieldsPath, customObjectListPath } from "@/features/custom-objects/paths";
import { customObjectsInPlan, listCustomObjectTypes } from "@/features/custom-objects/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgLimit } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "אובייקטים מותאמים" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * FLD-13 (owner (1147) ב): the business's own object types (נכס, פוליסה, קורס, רכב): a list, a card and fields, linked to a
 * contact or a deal. Owners and admins of a writable business whose plan holds `custom_objects` add and change types;
 * switching one off and removing one with no records need no plan key. RLS and the database's guard decide.
 */
export default async function CustomObjectsSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const [context, types, inPlan, typeLimit] = await Promise.all([
    getOrgContext(orgId),
    listCustomObjectTypes(orgId),
    customObjectsInPlan(orgId),
    orgLimit(orgId, "max_custom_objects"),
  ]);
  const admin = isAdminRole(context.role) && context.canWrite;
  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-soft">
        ישויות משלכם, כמו נכס, פוליסה, קורס או רכב: רשימה, כרטיס ושדות, עם קישור לאיש קשר או לעסקה. אוטומציות ודוחות לא פועלים עליהן.
      </p>
      {!inPlan ? (
        <Card>
          <CardBody>
            <p>אובייקטים מותאמים אינם כלולים בחבילה של העסק. סוגים שכבר הוגדרו נשארים, ואפשר לכבות או למחוק אותם.</p>
          </CardBody>
        </Card>
      ) : null}
      <Card aria-labelledby="custom-object-types-title">
        <CardHeader id="custom-object-types-title" title="הסוגים של העסק" />
        {types.length === 0 ? (
          <EmptyState title="עוד אין סוגים" description={admin && inPlan ? "סוג חדש מוסיפים בטופס שלמטה." : undefined} />
        ) : (
          <CardBody>
            <ul className="divide-y divide-line">
              {types.map((type) => (
                <li key={type.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <ObjectIcon icon={type.icon} className="size-5 text-ink-soft" />
                    <Link href={customObjectListPath(orgId, type.id)} className="break-words font-medium text-accent-strong hover:underline">
                      {type.plural}
                    </Link>
                    <span className="text-sm text-ink-soft">{`(${type.singular})`}</span>
                    {type.isActive ? null : <Badge tone="neutral">כבוי</Badge>}
                  </div>
                  {admin ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={customObjectFieldsPath(orgId, type.id)} className="text-sm font-medium text-accent underline underline-offset-4">
                          השדות של הסוג
                        </Link>
                      </div>
                      <CustomObjectTypeActions orgId={orgId} typeId={type.id} plural={type.plural} active={type.isActive} />
                      {inPlan ? (
                        <details>
                          <summary className="cursor-pointer text-sm text-accent-strong">שינוי שם וסמל</summary>
                          <div className="pt-3">
                            <CustomObjectTypeForm orgId={orgId} type={type} />
                          </div>
                        </details>
                      ) : null}
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardBody>
        )}
      </Card>
      {admin && inPlan ? (
        <Card aria-labelledby="new-custom-object-type-title">
          <CardHeader id="new-custom-object-type-title" title="סוג חדש" />
          <CardBody className="space-y-3">
            {typeLimit != null && types.length >= typeLimit ? (
              <p className="text-ink-soft">{`הגעתם למספר סוגי האובייקטים בחבילה (${typeLimit}). אפשר למחוק סוג שאין בו רשומות, או לבקש מבעלי העסק חבילה גדולה יותר.`}</p>
            ) : (
              <CustomObjectTypeForm orgId={orgId} />
            )}
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
