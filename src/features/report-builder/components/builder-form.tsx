"use client";

import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/field";

import { DATE_BUCKETS, DATE_BUCKET_LABELS, METRIC_FNS, METRIC_LABELS, RB_OBJECT_INFO, RB_OBJECTS, VIEWS, VIEW_LABELS, type RbKind, type RbObject } from "../catalog";
import type { RbSpec } from "../spec";

type FieldChoice = { key: string; label: string; kind: RbKind; group?: boolean; sum?: boolean };

type Props = {
  action: string;
  spec: RbSpec;
  fields: FieldChoice[];
  objectLabels: Record<RbObject, string>;
  // the saved report being edited, kept in the URL
  reportId?: string | null;
};

const isDate = (kind: RbKind) => kind === "date" || kind === "day";

/**
 * RPT-04: the builder's choices as a plain GET form, so the report on screen is the URL (shareable, back button works).
 * Changing the object starts again, because the fields belong to the object; the filter panel (LST-05) sits beside it.
 */
export function BuilderForm({ action, spec, fields, objectLabels, reportId }: Props) {
  const router = useRouter();
  const groupChoices = fields.flatMap((f) =>
    f.group ? (isDate(f.kind) ? DATE_BUCKETS.map((b) => ({ value: `${f.key}:${b}`, label: `${f.label} (${DATE_BUCKET_LABELS[b]})` })) : [{ value: f.key, label: f.label }]) : [],
  );
  const sumChoices = fields.filter((f) => f.sum);
  const dateChoices = fields.filter((f) => isDate(f.kind));
  const bounded = RB_OBJECT_INFO[spec.object].maxDays !== null;

  return (
    <form method="get" action={action} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {reportId ? <input type="hidden" name="id" value={reportId} /> : null}
      {spec.filter ? <input type="hidden" name="f" value={JSON.stringify(spec.filter)} /> : null}
      <div>
        <Label htmlFor="rb-object">מה סופרים</Label>
        <Select
          id="rb-object"
          name="o"
          defaultValue={spec.object}
          onChange={(e) => router.push(`${action}?${new URLSearchParams({ o: e.target.value, ...(reportId ? { id: reportId } : {}) }).toString()}`)}
        >
          {RB_OBJECTS.map((o) => (
            <option key={o} value={o}>
              {objectLabels[o]}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="rb-view">תצוגה</Label>
        <Select id="rb-view" name="v" defaultValue={spec.view}>
          {VIEWS.map((v) => (
            <option key={v} value={v}>
              {VIEW_LABELS[v]}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="rb-g1">קיבוץ לפי</Label>
        <Select id="rb-g1" name="g1" defaultValue={spec.groups[0] ?? ""}>
          <option value="">בלי קיבוץ</option>
          {groupChoices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="rb-g2">ואחר כך לפי</Label>
        <Select id="rb-g2" name="g2" defaultValue={spec.groups[1] ?? ""}>
          <option value="">בלי קיבוץ נוסף</option>
          {groupChoices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor="rb-m">מדד</Label>
        <Select id="rb-m" name="m" defaultValue={spec.metric.fn}>
          {METRIC_FNS.filter((fn) => fn === "count" || sumChoices.length > 0).map((fn) => (
            <option key={fn} value={fn}>
              {METRIC_LABELS[fn]}
            </option>
          ))}
        </Select>
      </div>
      {sumChoices.length > 0 ? (
        <div>
          <Label htmlFor="rb-mf">של השדה (לסכום, ממוצע וחציון)</Label>
          <Select id="rb-mf" name="mf" defaultValue={spec.metric.field ?? sumChoices[0].key}>
            {sumChoices.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {/* tasks and meetings always read one period of their own date (review H1) */}
      {bounded ? null : (
        <div>
          <Label htmlFor="rb-d">תאריך הדוח (לסינון התקופה בדשבורד)</Label>
          <Select id="rb-d" name="d" defaultValue={spec.date_field ?? ""}>
            <option value="">ברירת המחדל</option>
            {dateChoices.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
      )}
      <div>
        <Label htmlFor="rb-p">{bounded ? "תקופה בימים, עד היום" : "תקופה למספר, בימים"}</Label>
        <Input id="rb-p" name="p" type="number" min={1} max={366} inputMode="numeric" defaultValue={spec.period_days ?? 30} />
      </div>
      <div className="flex items-end">
        <Button type="submit">הצגת הדוח</Button>
      </div>
    </form>
  );
}
