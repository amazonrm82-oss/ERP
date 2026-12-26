"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { BULK_ROUNDING_LABELS, BULK_ROUNDINGS, type BulkRounding, type BulkTarget } from "@/features/price-lists/bulk";
import { tierText } from "@/features/price-lists/display";
import { formatMoney } from "@/lib/format";

import { applyBulkPricesAction, previewBulkPricesAction, type BulkInput, type BulkPreview } from "../actions";

type Option = { id: string; label: string };

/**
 * PL-05: pick a category or a price list, a percent and a rounding; "תצוגה מקדימה" shows every price that changes; "עדכון"
 * changes exactly what the preview showed (the database refuses when the prices changed meanwhile).
 */
export function BulkPricesForm({ orgId, categories, lists }: { orgId: string; categories: Option[]; lists: Option[] | null }) {
  const toast = useToast();
  const [target, setTarget] = useState<BulkTarget>("category");
  const [targetId, setTargetId] = useState("");
  const [percent, setPercent] = useState("");
  const [rounding, setRounding] = useState<BulkRounding>("agora");
  const [preview, setPreview] = useState<{ input: BulkInput; data: BulkPreview } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const options = target === "category" ? categories : (lists ?? []);
  const changed = () => {
    setPreview(null);
    setError(null);
  };

  const runPreview = () =>
    start(async () => {
      setError(null);
      if (!targetId) {
        setError(target === "category" ? "יש לבחור קטגוריה." : "יש לבחור מחירון.");
        return;
      }
      const input: BulkInput = { target, targetId, percent, rounding };
      const result = await previewBulkPricesAction(orgId, input);
      if (!result.ok || !result.data) {
        setPreview(null);
        setError(result.ok ? "התצוגה המקדימה נכשלה." : result.message);
        return;
      }
      setPreview({ input, data: result.data });
    });

  const runApply = () =>
    start(async () => {
      if (!preview) return;
      const result = await applyBulkPricesAction(orgId, preview.input, preview.data.fingerprint);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast(result.message ?? "המחירים עודכנו.");
      setPreview(null);
    });

  const data = preview?.data ?? null;
  const blocked = data !== null && (data.tooHigh || data.tooMany || data.count === 0);
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="מה מעדכנים"
          name="target"
          value={target}
          onChange={(event) => {
            setTarget(event.target.value as BulkTarget);
            setTargetId("");
            changed();
          }}
        >
          <option value="category">המחיר במוצרים של קטגוריה</option>
          {lists !== null ? <option value="price_list">המחירים הקבועים במחירון</option> : null}
        </SelectField>
        <SelectField
          label={target === "category" ? "קטגוריה" : "מחירון"}
          name="target_id"
          required
          value={targetId}
          hint={target === "category" ? "כולל תת-הקטגוריות. מוצרים בארכיון לא משתנים." : "שורות של הנחה באחוזים לא משתנות: הן הולכות אחרי המחיר במוצר."}
          onChange={(event) => {
            setTargetId(event.target.value);
            changed();
          }}
        >
          <option value="">בחירה</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <TextField
          label="שינוי באחוזים"
          name="percent"
          required
          dir="ltr"
          inputMode="decimal"
          autoComplete="off"
          placeholder="5"
          hint="למשל 5 להעלאה של 5%, או -10 להורדה של 10%."
          value={percent}
          onChange={(event) => {
            setPercent(event.target.value);
            changed();
          }}
        />
        <SelectField
          label="עיגול"
          name="rounding"
          value={rounding}
          onChange={(event) => {
            setRounding(event.target.value as BulkRounding);
            changed();
          }}
        >
          {BULK_ROUNDINGS.map((value) => (
            <option key={value} value={value}>
              {BULK_ROUNDING_LABELS[value]}
            </option>
          ))}
        </SelectField>
      </div>
      <FormError message={error} />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={runPreview} loading={pending && preview === null}>
          תצוגה מקדימה
        </Button>
        {data && !blocked ? (
          <Button onClick={runApply} loading={pending && preview !== null}>
            עדכון {data.count.toLocaleString("he-IL")} מחירים
          </Button>
        ) : null}
      </div>
      {data ? (
        <div className="space-y-3" role="status">
          <p className="text-md">
            {data.count === 0 ? "אין מחירים שמשתנים." : `ישתנו ${data.count.toLocaleString("he-IL")} מחירים.`}
            {data.skippedDiscount > 0 ? ` ${data.skippedDiscount.toLocaleString("he-IL")} שורות של הנחה באחוזים לא משתנות.` : ""}
          </p>
          {data.tooMany ? <p className="text-sm text-danger">אפשר לעדכן עד 2,000 מחירים בפעם אחת. בחרו קטגוריה קטנה יותר.</p> : null}
          {data.tooHigh ? <p className="text-sm text-danger">אחד המחירים החדשים גבוה מדי.</p> : null}
          {data.rows.length > 0 ? (
            <Table caption="המחירים שישתנו">
              <thead>
                <tr>
                  <Th>מוצר</Th>
                  {preview?.input.target === "price_list" ? <Th>כמות</Th> : null}
                  <Th>מחיר היום</Th>
                  <Th>מחיר חדש</Th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <Tr key={row.id}>
                    <Td className="break-words">
                      <bdi>{row.name}</bdi>
                    </Td>
                    {preview?.input.target === "price_list" ? <Td className="whitespace-nowrap">{tierText(row.minQuantity ?? 0)}</Td> : null}
                    <Td className="whitespace-nowrap">{formatMoney(row.oldAgorot)}</Td>
                    <Td className="whitespace-nowrap font-semibold">{formatMoney(row.newAgorot)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          ) : null}
          {data.more ? <p className="text-sm text-ink-soft">מוצגים 200 הראשונים. העדכון יחול על כל {data.count.toLocaleString("he-IL")} המחירים.</p> : null}
          <p className="text-sm text-ink-soft">המחירים נשמרים ביומן השינויים של כל מוצר. מסמכים שכבר נוצרו לא משתנים.</p>
        </div>
      ) : null}
    </div>
  );
}
