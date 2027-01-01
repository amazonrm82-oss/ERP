import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { ObjectIcon } from "@/features/custom-objects/components/object-icon";
import { customObjectListPath, customObjectsSettingsPath } from "@/features/custom-objects/paths";
import { listCustomObjectTypes } from "@/features/custom-objects/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "אובייקטים מותאמים" };

type Props = { params: Promise<{ orgId: string }> };

/** FLD-13: the business's active object types, each leading to its list. */
export default async function CustomObjectsIndexPage({ params }: Props) {
  const { orgId } = await params;
  const [context, types] = await Promise.all([getOrgContext(orgId), listCustomObjectTypes(orgId, { activeOnly: true })]);
  return (
    <>
      <PageHeader title="אובייקטים מותאמים" description="הישויות שהעסק הגדיר, כמו נכסים, פוליסות או קורסים." />
      {types.length === 0 ? (
        <Card>
          <EmptyState
            title="עוד אין סוגים"
            description={isAdminRole(context.role) ? "סוגים מגדירים בהגדרות, בעמוד אובייקטים מותאמים." : "בעלי העסק ומנהלי המערכת מגדירים סוגים בהגדרות."}
          />
          {isAdminRole(context.role) ? (
            <CardBody>
              <Link href={customObjectsSettingsPath(orgId)} className="font-medium text-accent underline underline-offset-4">
                להגדרת סוג
              </Link>
            </CardBody>
          ) : null}
        </Card>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {types.map((type) => (
            <li key={type.id}>
              <Link href={customObjectListPath(orgId, type.id)} className="flex min-h-11 items-center gap-3 rounded-lg border border-line bg-surface p-4 hover:bg-canvas">
                <ObjectIcon icon={type.icon} className="size-5 text-ink-soft" />
                <span className="break-words font-medium">{type.plural}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
