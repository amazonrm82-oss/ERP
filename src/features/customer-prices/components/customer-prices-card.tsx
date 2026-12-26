import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { priceInput, unitPriceText } from "@/features/price-lists/display";
import { specialPriceApplies } from "@/features/price-lists/customer-price";
import { validityText } from "@/features/price-lists/status";
import { VAT_KINDS, type VatKind } from "@/features/products/schema";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { zoneDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

import { getCustomerPricesAccess, listCustomerPrices } from "../queries";
import { CUSTOMER_PRICES_NOT_IN_PLAN, type CustomerSubject } from "../schema";
import { CustomerPriceButton, RemoveCustomerPriceButton } from "./customer-price-forms";

/**
 * PL-04: the customer's special prices, one per product. Shown while there are any (to whoever reads the record), or to
 * whoever may set one while the plan holds the key. Owners, admins and catalog editors set and remove them.
 */
export async function CustomerPricesCard({ orgId, subject }: { orgId: string; subject: CustomerSubject }) {
  const [access, rows, context] = await Promise.all([getCustomerPricesAccess(orgId), listCustomerPrices(orgId, subject), getOrgContext(orgId)]);
  if (rows.length === 0 && !(access.inPlan && access.canWrite)) return null;
  const canWrite = access.inPlan && access.canWrite;
  const supabase = await createClient();
  const settings = must(
    await supabase.from("org_document_settings").select("prices_include_vat").eq("organization_id", orgId).maybeSingle(),
    "org document settings",
  );
  const businessIncludesVat = settings?.prices_include_vat === true;
  const today = zoneDate(new Date(), context.org.timeZone);
  const titleId = `special-prices-${subject.id}`;
  return (
    <Card aria-labelledby={titleId} className="print:hidden">
      <CardHeader
        id={titleId}
        title="מחירים מיוחדים"
        action={canWrite ? <CustomerPriceButton orgId={orgId} subject={subject} initial={null} businessIncludesVat={businessIncludesVat} /> : null}
      />
      <CardBody>
        {!access.inPlan && rows.length > 0 ? <p className="mb-2 text-sm text-ink-soft">{CUSTOMER_PRICES_NOT_IN_PLAN}</p> : null}
        {rows.length === 0 ? (
          <p className="text-sm text-ink-soft">אין מחירים מיוחדים. מחיר מיוחד למוצר גובר על המחירון של הלקוח.</p>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((row) => {
              const name = row.productName ?? "מוצר";
              const applies = specialPriceApplies(row, today);
              return (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="text-md font-semibold break-words">
                      <bdi>{name}</bdi>
                    </p>
                    <p className="text-sm text-ink-soft">
                      {unitPriceText(row, (VAT_KINDS as readonly string[]).includes(row.vatKind ?? "") ? (row.vatKind as VatKind) : "taxable")} · {validityText(row)}
                      {applies ? "" : " · לא בתוקף היום"}
                    </p>
                    {row.note ? (
                      <p className="text-sm break-words text-ink-soft">
                        <bdi>{row.note}</bdi>
                      </p>
                    ) : null}
                  </div>
                  {canWrite ? (
                    <div className="flex gap-1">
                      <CustomerPriceButton
                        orgId={orgId}
                        subject={subject}
                        businessIncludesVat={businessIncludesVat}
                        initial={{
                          productId: row.productId,
                          productName: name,
                          price: priceInput(row.priceAgorot),
                          includesVat: row.priceIncludesVat,
                          validFrom: row.validFrom ?? "",
                          validTo: row.validTo ?? "",
                          note: row.note ?? "",
                        }}
                      />
                      <RemoveCustomerPriceButton orgId={orgId} subject={subject} priceId={row.id} productName={name} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
