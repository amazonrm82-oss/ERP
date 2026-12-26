import type { Metadata } from "next";

import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { BulkPricesForm } from "@/features/bulk-prices/components/bulk-prices-form";
import { canEditCatalog } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { listPriceLists } from "@/features/price-lists/queries";
import { listProductCategories } from "@/features/products/list-queries";
import { categoryOptions } from "@/features/products/lists";
import { productsPath } from "@/features/products/paths";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "עדכון מחירים גורף" };

type Props = { params: Promise<{ orgId: string }> };

/** PL-05: a raise (or a cut) by percent for a category or a price list, with a preview. Catalog editors, with the plan key. */
export default async function BulkPricesPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const [granted, inPlan, hasLists] = await Promise.all([
    getMyPermissions(orgId),
    orgHasFeature(orgId, "bulk_price_update"),
    orgHasFeature(orgId, "price_lists"),
  ]);
  const canEdit = canEditCatalog(context.role, granted) && context.canWrite;
  const back = { href: productsPath(orgId), label: "מוצרים" };
  if (!canEdit || !inPlan) {
    return (
      <>
        <PageHeader title="עדכון מחירים גורף" back={back} />
        <EmptyState
          title={inPlan ? "אין לכם הרשאה לעדכן מחירים" : "לא כלול בחבילה"}
          description={
            inPlan
              ? "מעדכנים בעלים, מנהלי מערכת ומי שקיבל הרשאה לערוך את הקטלוג."
              : 'עדכון מחירים גורף אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב"הגדרות > חבילה ושימוש".'
          }
        />
      </>
    );
  }
  const [categories, lists] = await Promise.all([listProductCategories(orgId), hasLists ? listPriceLists(orgId) : Promise.resolve(null)]);
  return (
    <>
      <PageHeader title="עדכון מחירים גורף" description="העלאה או הורדה באחוז לכל המוצרים של קטגוריה, או לכל המחירים הקבועים במחירון." back={back} />
      <BulkPricesForm
        orgId={orgId}
        categories={categoryOptions(categories).map((c) => ({ id: c.id, label: c.label }))}
        lists={lists ? lists.map((l) => ({ id: l.id, label: l.name })) : null}
      />
    </>
  );
}
