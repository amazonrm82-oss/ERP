import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { AssetDeleteButton } from "@/features/field-service/components/asset-delete";
import { AssetForm } from "@/features/field-service/components/asset-form";
import { RecordServiceCallsCard } from "@/features/field-service/components/record-service-calls-card";
import { WARRANTY_LABELS, warrantyState } from "@/features/field-service/model";
import { assetsPath } from "@/features/field-service/paths";
import { getAsset } from "@/features/field-service/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDate, zoneDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "נכס" };

type Props = { params: Promise<{ orgId: string; assetId: string }> };

// FSM-01: one asset: its details (editable by whoever may edit its customer record; RLS decides the save).
export default async function AssetPage({ params }: Props) {
  const { orgId, assetId } = await params;
  if (!isUuid(assetId)) notFound();
  const [context, access, terms] = await Promise.all([getOrgContext(orgId), getFieldServiceAccess(orgId), getOrgTerms(orgId)]);
  const asset = await getAsset(orgId, assetId);
  if (!asset) notFound();
  const editable = context.canWrite && access.inPlan;
  const choice = (id: string | null, names: Map<string, string>) => (id && names.has(id) ? { id, label: names.get(id) || "ללא שם" } : null);
  const state = warrantyState(asset.warranty_ends_on, zoneDate(new Date(), context.org.timeZone));
  const contact = choice(asset.contact_id, asset.names.contacts);
  const company = choice(asset.company_id, asset.names.companies);
  const deal = choice(asset.deal_id, asset.names.deals);

  return (
    <>
      <PageHeader
        title={asset.name}
        description={[asset.serial_number ? `מספר סידורי ${asset.serial_number}` : null, state !== "none" ? `${WARRANTY_LABELS[state]} (${formatDate(asset.warranty_ends_on)})` : null].filter(Boolean).join(" · ") || undefined}
        back={{ href: assetsPath(orgId), label: "נכסים מותקנים" }}
      />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
        <Card>
          <CardBody>
            {editable ? (
              <AssetForm
                orgId={orgId}
                assetId={asset.id}
                initial={{
                  name: asset.name,
                  serial_number: asset.serial_number ?? "",
                  installed_on: asset.installed_on ?? "",
                  warranty_ends_on: asset.warranty_ends_on ?? "",
                  address: asset.address ?? "",
                  notes: asset.notes ?? "",
                  product: asset.product_id ? { id: asset.product_id, name: asset.names.products.get(asset.product_id) || "מוצר" } : null,
                  contact,
                  company,
                  deal,
                }}
                terms={{ contact: terms.contact.singular, deal: terms.deal.singular }}
              />
            ) : (
              <dl className="grid gap-3 sm:grid-cols-2">
                <div>
                  <dt className="text-ink-soft">מוצר</dt>
                  <dd>{asset.product_id ? (asset.names.products.get(asset.product_id) ?? "") : "—"}</dd>
                </div>
                <div>
                  <dt className="text-ink-soft">כתובת ההתקנה</dt>
                  <dd>{asset.address ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-ink-soft">תאריך התקנה</dt>
                  <dd>{asset.installed_on ? formatDate(asset.installed_on) : "—"}</dd>
                </div>
                <div>
                  <dt className="text-ink-soft">סוף האחריות</dt>
                  <dd>{asset.warranty_ends_on ? formatDate(asset.warranty_ends_on) : "—"}</dd>
                </div>
                {asset.notes ? (
                  <div className="sm:col-span-2">
                    <dt className="text-ink-soft">הערות</dt>
                    <dd className="whitespace-pre-line break-words">{asset.notes}</dd>
                  </div>
                ) : null}
              </dl>
            )}
          </CardBody>
        </Card>
        {/* FSM-02: the service calls of this asset */}
        <RecordServiceCallsCard orgId={orgId} subject={{ kind: "asset", id: asset.id }} canCreate={editable} timeZone={context.org.timeZone} />
        </div>
        <Card aria-labelledby="asset-links">
          <CardHeader id="asset-links" title="מקושר אל" />
          <CardBody className="space-y-2">
            {contact ? (
              <p>
                <span className="text-ink-soft">{`${terms.contact.singular}: `}</span>
                <Link href={paths.contact(orgId, contact.id)} className="text-accent-strong hover:underline">
                  {contact.label}
                </Link>
              </p>
            ) : null}
            {company ? (
              <p>
                <span className="text-ink-soft">חברה: </span>
                <Link href={paths.company(orgId, company.id)} className="text-accent-strong hover:underline">
                  {company.label}
                </Link>
              </p>
            ) : null}
            {deal ? (
              <p>
                <span className="text-ink-soft">{`${terms.deal.singular}: `}</span>
                <Link href={paths.deal(orgId, deal.id)} className="text-accent-strong hover:underline">
                  {deal.label}
                </Link>
              </p>
            ) : null}
            {!contact && !company && !deal ? <p className="text-ink-soft">הנכס לא מקושר לרשומה שאפשר לראות.</p> : null}
            {editable ? (
              <div className="pt-2">
                <AssetDeleteButton orgId={orgId} assetId={asset.id} />
              </div>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
