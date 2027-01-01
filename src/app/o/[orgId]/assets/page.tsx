import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input, Label } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { WARRANTY_LABELS, warrantyState } from "@/features/field-service/model";
import { assetPath, newAssetPath } from "@/features/field-service/paths";
import { ASSET_LIST_LIMIT, listAssets } from "@/features/field-service/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, zoneDate } from "@/lib/format";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "נכסים מותקנים" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

// FSM-01: the assets installed at customers the user reads (RLS: the asset's contact, else company, else deal).
export default async function AssetsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const [context, access] = await Promise.all([getOrgContext(orgId), getFieldServiceAccess(orgId)]);
  const q = firstParam(query.q);
  const { items, more } = await listAssets(orgId, { query: q });
  const today = zoneDate(new Date(), context.org.timeZone);
  const canAdd = context.canWrite && access.inPlan;

  return (
    <>
      <PageHeader
        title="נכסים מותקנים"
        description="מה הותקן אצל כל לקוח: מוצר, מספר סידורי, כתובת ואחריות."
        actions={canAdd ? <ButtonLink href={newAssetPath(orgId)}>נכס חדש</ButtonLink> : null}
      />
      <div className="space-y-5">
        {!access.inPlan ? (
          <Card>
            <CardBody>
              <p>שירות שטח לא כלול בחבילה של העסק. אפשר לראות את הנכסים הקיימים, ואי אפשר להוסיף או לשנות נכסים.</p>
            </CardBody>
          </Card>
        ) : null}
        <form method="get" className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <Label htmlFor="asset-search">חיפוש לפי שם או מספר סידורי</Label>
            <Input id="asset-search" name="q" defaultValue={q} maxLength={100} autoComplete="off" />
          </div>
          <button type="submit" className="sr-only">
            חיפוש
          </button>
        </form>
        {items.length === 0 ? (
          <EmptyState kind={q ? "search" : "start"} title={q ? "לא נמצאו נכסים" : "עוד אין נכסים"} description={canAdd && !q ? "נכס נוסף מכרטיס הלקוח או מהכפתור \"נכס חדש\"." : undefined} />
        ) : (
          <Card>
            <Table caption="נכסים מותקנים" hideCaption>
              <thead>
                <tr>
                  <Th>נכס</Th>
                  <Th>לקוח</Th>
                  <Th>מספר סידורי</Th>
                  <Th>הותקן</Th>
                  <Th>אחריות</Th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => {
                  const state = warrantyState(a.warranty_ends_on, today);
                  return (
                    <Tr key={a.id}>
                      <Td>
                        <Link href={assetPath(orgId, a.id)} className="font-medium text-accent underline-offset-4 hover:underline">
                          {a.name}
                        </Link>
                        {a.productName ? <span className="block text-sm text-ink-soft">{a.productName}</span> : null}
                      </Td>
                      <Td>{a.customerName ?? ""}</Td>
                      <Td dir="ltr" className="text-start">
                        {a.serial_number ?? ""}
                      </Td>
                      <Td>{a.installed_on ? formatDate(a.installed_on) : ""}</Td>
                      <Td>
                        {state === "none" ? "" : (
                          <span className="flex flex-wrap items-center gap-2">
                            <span>{formatDate(a.warranty_ends_on)}</span>
                            <Badge tone={state === "active" ? "success" : state === "ending" ? "warning" : "neutral"}>{WARRANTY_LABELS[state]}</Badge>
                          </span>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
        )}
        {more ? <p className="text-sm text-ink-soft">{`מוצגים ${ASSET_LIST_LIMIT} הנכסים האחרונים. חפשו לפי שם או מספר סידורי כדי למצוא נכס ישן יותר.`}</p> : null}
      </div>
    </>
  );
}
