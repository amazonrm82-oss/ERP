import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { zoneDate } from "@/lib/format";

import { getFieldServiceAccess } from "../access";
import { WARRANTY_LABELS, warrantyState } from "../model";
import { assetPath, assetsPath, newAssetPath, type FieldServiceSubject } from "../paths";
import { listAssets } from "../queries";

type Props = { orgId: string; subject: FieldServiceSubject; canCreate: boolean; timeZone: string };

/** FSM-01: the assets installed at a contact or company, or on a deal, and "הוספת נכס". Hidden while there is nothing to show. */
export async function RecordAssetsCard({ orgId, subject, canCreate, timeZone }: Props) {
  const access = await getFieldServiceAccess(orgId);
  const { items, more } = await listAssets(orgId, { subject });
  const mayAdd = canCreate && access.inPlan;
  if (items.length === 0 && !mayAdd) return null;
  const today = zoneDate(new Date(), timeZone);
  return (
    <Card aria-labelledby={`assets-${subject.id}`}>
      <CardHeader id={`assets-${subject.id}`} title="נכסים מותקנים" />
      <CardBody className="space-y-3">
        {items.length > 0 ? (
          <ul className="space-y-2">
            {items.map((asset) => {
              const state = warrantyState(asset.warranty_ends_on, today);
              return (
                <li key={asset.id} className="flex flex-wrap items-center gap-2">
                  <Link href={assetPath(orgId, asset.id)} className="break-words text-accent-strong hover:underline">
                    {asset.name}
                  </Link>
                  {asset.serial_number ? (
                    <span className="text-sm text-ink-soft" dir="ltr">
                      {asset.serial_number}
                    </span>
                  ) : null}
                  {state !== "none" ? <Badge tone={state === "active" ? "success" : state === "ending" ? "warning" : "neutral"}>{WARRANTY_LABELS[state]}</Badge> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-ink-soft">עוד לא נרשמו נכסים.</p>
        )}
        {more ? (
          <Link href={assetsPath(orgId)} className="text-sm text-accent-strong hover:underline">
            לכל הנכסים
          </Link>
        ) : null}
        {mayAdd ? (
          <ButtonLink href={newAssetPath(orgId, subject)} variant="secondary" size="sm">
            הוספת נכס
          </ButtonLink>
        ) : null}
      </CardBody>
    </Card>
  );
}
