"use client";

import { useState, useTransition } from "react";

import { FormError } from "@/components/ui/feedback";
import { Select } from "@/components/ui/field";

import { setForecastCategoryAction } from "../actions";
import { FORECAST_CATEGORIES, FORECAST_CATEGORY_LABELS, isForecastCategory, type ForecastCategory } from "../categories";

/** GOL-05: the rep's forecast category on the deal card (saved on change). */
export function ForecastCategoryForm({ orgId, dealId, value, canEdit }: { orgId: string; dealId: string; value: ForecastCategory | null; canEdit: boolean }) {
  const [shown, setShown] = useState<string>(value ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!canEdit) {
    return <p className="text-md">{value ? FORECAST_CATEGORY_LABELS[value] : "לא נקבעה"}</p>;
  }
  return (
    <div className="space-y-1.5">
      <label htmlFor={`forecast-${dealId}`} className="block text-sm font-medium">
        קטגוריית תחזית
      </label>
      <Select
        id={`forecast-${dealId}`}
        value={shown}
        disabled={pending}
        onChange={(event) => {
          const next = event.target.value;
          const before = shown;
          setShown(next);
          setError(null);
          startTransition(async () => {
            const result = await setForecastCategoryAction(orgId, dealId, isForecastCategory(next) ? next : null);
            if (!result.ok) {
              setShown(before);
              setError(result.message);
            }
          });
        }}
      >
        <option value="">לא נקבעה</option>
        {FORECAST_CATEGORIES.map((category) => (
          <option key={category} value={category}>
            {FORECAST_CATEGORY_LABELS[category]}
          </option>
        ))}
      </Select>
      <FormError message={error} />
    </div>
  );
}
