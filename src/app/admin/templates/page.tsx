import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { canDo } from "@/features/platform/labels";
import { platformReady } from "@/features/platform/queries";
import { KIND_LABELS } from "@/features/platform/templates";
import { saveAutomationTemplateAction, saveIndustryTemplateAction } from "@/features/platform/templates-actions";
import { listPlatformTemplates } from "@/features/platform/templates-queries";
import { formatDateTime, formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "תבניות" };

// ADM-06 (616) ב: what businesses get, and a newer draft waiting to be published
function publishedLine(published: number | null, latest: number): string {
  if (published === null) return `טיוטה בלבד (גרסה ${latest}), עוד לא פורסמה`;
  return latest > published ? `מפורסמת גרסה ${published} · טיוטה ${latest} ממתינה לפרסום` : `מפורסמת גרסה ${published}`;
}

// ADM-06: industry templates, kits and automation templates, kept in the database and changed here without a code
// deploy. Every platform role reads; only the platform owner saves (a new version each time, logged). A business keeps
// what it already got: applying a template only adds what is missing.
export default async function AdminTemplatesPage() {
  const me = await platformReady();
  if (!me) return null;
  const lists = await listPlatformTemplates();
  const canEdit = canDo(me.role, []);

  return (
    <>
      <PageHeader
        title="תבניות"
        description="תבניות ענף, ערכות ענף ותבניות אוטומציה שעסקים מוסיפים לעצמם. כל שמירה יוצרת טיוטה, ורק פרסום מעביר אותה לעסקים. עסק שכבר החיל גרסה קודמת שומר את מה שקיבל."
      />
      <div className="space-y-5">
        <Card aria-labelledby="industry-templates">
          <CardHeader id="industry-templates" title="תבניות וערכות ענף" />
          <ul className="divide-y divide-line">
            {lists.industry.map((t) => (
              <li key={t.key} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1">
                  <Link href={paths.adminIndustryTemplate(t.key)} className="font-medium break-words text-accent-strong underline underline-offset-4">
                    {t.title ?? t.key}
                  </Link>
                  <p className="text-sm text-ink-soft" dir="ltr">
                    {t.key}
                  </p>
                  <p className="text-sm text-ink-soft">
                    {`${publishedLine(t.version, t.latest)} · עודכנה ${formatDateTime(t.updated_at)} · הוחלה ב-${formatNumber(t.businesses)} עסקים`}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  <Badge tone={t.kind === "kit" ? "accent" : "neutral"}>{KIND_LABELS[t.kind]}</Badge>
                  {t.hidden ? <Badge tone="warning">מוסתרת</Badge> : null}
                </div>
              </li>
            ))}
          </ul>
        </Card>

        <Card aria-labelledby="automation-templates">
          <CardHeader id="automation-templates" title="תבניות אוטומציה" />
          <ul className="divide-y divide-line">
            {lists.automation.map((t) => (
              <li key={t.key} className="px-4 py-3 sm:px-5">
                <Link href={paths.adminAutomationTemplate(t.key)} className="font-medium break-words text-accent-strong underline underline-offset-4">
                  {t.title}
                </Link>
                <p className="text-sm text-ink-soft">
                  <span dir="ltr">{t.key}</span>
                  {` · ${publishedLine(t.version, t.latest)} · עודכנה ${formatDateTime(t.updated_at)}`}
                </p>
                {t.hidden ? <Badge tone="warning">מוסתרת</Badge> : null}
              </li>
            ))}
          </ul>
        </Card>

        {canEdit ? (
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <Card aria-labelledby="new-industry-template">
              <CardHeader id="new-industry-template" title="תבנית ענף חדשה" />
              <CardBody>
                <PlatformForm action={saveIndustryTemplateAction} submitLabel="שמירת טיוטה">
                  <TextField label="מפתח" name="key" dir="ltr" required hint="אותיות אנגליות קטנות, ספרות וקו תחתון. אי אפשר לשנות אחר כך." />
                  <SelectField label="סוג" name="kind" defaultValue="template">
                    <option value="template">{KIND_LABELS.template}</option>
                    <option value="kit">{KIND_LABELS.kit}</option>
                  </SelectField>
                  <TextareaField label="תוכן (JSON)" name="body" dir="ltr" rows={10} required hint='באותו מבנה של תבנית קיימת. השדה "industry" זהה למפתח.' />
                  <TextareaField label="מוצרים לדוגמה (JSON, לתבנית ענף בלבד)" name="products" dir="ltr" rows={4} defaultValue="[]" />
                  <TextField label="הערה" name="note" maxLength={300} />
                </PlatformForm>
              </CardBody>
            </Card>
            <Card aria-labelledby="new-automation-template">
              <CardHeader id="new-automation-template" title="תבנית אוטומציה חדשה" />
              <CardBody>
                <PlatformForm action={saveAutomationTemplateAction} submitLabel="שמירת טיוטה">
                  <TextField label="מפתח" name="key" dir="ltr" required hint="אותיות אנגליות קטנות, ספרות וקו תחתון. אי אפשר לשנות אחר כך." />
                  <TextField label="כותרת" name="title" maxLength={80} required />
                  <TextareaField label="תיאור" name="description" maxLength={600} required />
                  <TextField label="מה חסר (לא חובה)" name="missing" maxLength={300} hint="מוצג לעסק כשאין אצלו סטטוס או תהליך מכירה שהתבנית צריכה." />
                  <TextareaField
                    label="הכלל (JSON, במבנה של בונה האוטומציות)"
                    name="rule"
                    dir="ltr"
                    rows={10}
                    required
                    hint='מקומות למילוי: "trigger_to": {"status_name": "<שם>"} ו-"pipeline_id": {"pipeline": "first_open"} בפעולת יצירת עסקה.'
                  />
                  <TextField label="הערה" name="note" maxLength={300} />
                </PlatformForm>
              </CardBody>
            </Card>
          </div>
        ) : (
          <p className="text-sm text-ink-soft">רק בעל הפלטפורמה משנה תבניות.</p>
        )}
      </div>
    </>
  );
}
