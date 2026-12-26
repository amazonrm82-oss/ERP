import "server-only";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { orgHasFeature } from "@/features/settings/queries";

import { isForecastCategory } from "../categories";
import { ForecastCategoryForm } from "./forecast-category-form";

/** GOL-05: the forecast category on the deal card, while the plan holds the key and the deal is open. */
export async function ForecastCategorySection({ orgId, dealId, value, canEdit }: { orgId: string; dealId: string; value: string | null; canEdit: boolean }) {
  if (!(await orgHasFeature(orgId, "forecast_categories"))) return null;
  return (
    <Card aria-labelledby="deal-forecast-title">
      <CardHeader id="deal-forecast-title" title="תחזית" />
      <CardBody className="space-y-2">
        <ForecastCategoryForm orgId={orgId} dealId={dealId} value={isForecastCategory(value) ? value : null} canEdit={canEdit} />
        <p className="text-sm text-ink-soft">בטוח, סביר או אפשרי: הנציג קובע כמה העסקה קרובה לסגירה. מופיע בלוח התוצאות.</p>
      </CardBody>
    </Card>
  );
}
