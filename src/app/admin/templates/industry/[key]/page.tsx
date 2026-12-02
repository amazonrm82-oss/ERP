import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextareaField, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { canDo } from "@/features/platform/labels";
import { platformReady } from "@/features/platform/queries";
import { KIND_LABELS, prettyJson, publishedVersion, TEMPLATE_KEY_PATTERN, versionState } from "@/features/platform/templates";
import {
  setIndustryTemplateHiddenAction,
  publishIndustryTemplateAction,
  restoreIndustryTemplateAction,
  saveIndustryTemplateAction,
} from "@/features/platform/templates-actions";
import { getPlatformIndustryTemplate } from "@/features/platform/templates-queries";
import { formatDateTime, formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "תבנית ענף" };

type Props = { params: Promise<{ key: string }> };

// ADM-06: one industry template or kit: edit it as a new version, see earlier versions and bring one back.
export default async function AdminIndustryTemplatePage({ params }: Props) {
  const me = await platformReady();
  if (!me) return null;
  const { key } = await params;
  if (!TEMPLATE_KEY_PATTERN.test(key)) notFound();
  const detail = await getPlatformIndustryTemplate(key);
  if (!detail) notFound();
  // the editor starts from the newest saved version (a draft when newer); businesses get the published one
  const current = detail.versions[0];
  const published = publishedVersion(detail.versions);
  const canEdit = canDo(me.role, []);
  const applied = new Map(detail.applied.map((a) => [a.version, a.businesses]));

  return (
    <>
      <PageHeader title={`${KIND_LABELS[detail.kind]}: ${key}`} description={'שמירה יוצרת טיוטה; רק "פרסום לעסקים" מעביר אותה לעסקים. עסק שכבר החיל גרסה קודמת שומר את מה שקיבל.'} />
      <p className="mb-4 text-md">
        <Link href={paths.adminTemplates} className="text-accent-strong underline underline-offset-4">
          לכל התבניות
        </Link>
      </p>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card aria-labelledby="template-current">
          <CardHeader id="template-current" title={`עריכה (מגרסה ${current?.version ?? "-"}; מפורסמת: ${published ?? "אין"})`} />
          <CardBody>
            {canEdit ? (
              <PlatformForm action={saveIndustryTemplateAction} submitLabel="שמירה כטיוטה">
                <input type="hidden" name="key" value={key} />
                <input type="hidden" name="kind" value={detail.kind} />
                <TextareaField label="תוכן (JSON)" name="body" dir="ltr" rows={24} required defaultValue={prettyJson(current?.body ?? {})} />
                {detail.kind === "template" ? (
                  <TextareaField label="מוצרים לדוגמה (JSON)" name="products" dir="ltr" rows={8} defaultValue={prettyJson(current?.products ?? [])} />
                ) : null}
                <TextField label="מה השתנה (לא חובה)" name="note" maxLength={300} />
              </PlatformForm>
            ) : (
              <pre className="max-h-[32rem] overflow-auto rounded-md bg-canvas border border-line p-3 text-sm" dir="ltr">
                {prettyJson({ body: current?.body, products: current?.products })}
              </pre>
            )}
          </CardBody>
        </Card>

        <Card aria-labelledby="template-versions">
          <CardHeader id="template-versions" title="גרסאות" />
          <ul className="divide-y divide-line">
            {detail.versions.map((v, index) => (
              <li key={v.version} className="space-y-1.5 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{`גרסה ${v.version}`}</p>
                  {versionState(v, published) === "current" ? <Badge tone="success">מפורסמת</Badge> : null}
                  {versionState(v, published) === "draft" ? <Badge tone="warning">טיוטה</Badge> : null}
                </div>
                <p className="text-sm text-ink-soft">{formatDateTime(v.created_at)}</p>
                {v.note ? <p className="text-sm break-words">{v.note}</p> : null}
                <p className="text-sm text-ink-soft">{`הוחלה ב-${formatNumber(applied.get(v.version) ?? 0)} עסקים`}</p>
                {canEdit && versionState(v, published) === "draft" ? (
                  <PlatformForm action={publishIndustryTemplateAction} submitLabel="פרסום לעסקים" className="space-y-2">
                    <input type="hidden" name="key" value={key} />
                    <input type="hidden" name="version" value={v.version} />
                  </PlatformForm>
                ) : null}
                {canEdit && index > 0 ? (
                  <PlatformForm action={restoreIndustryTemplateAction} submitLabel="שחזור כטיוטה חדשה" className="space-y-2">
                    <input type="hidden" name="key" value={key} />
                    <input type="hidden" name="version" value={v.version} />
                  </PlatformForm>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
        {/* ADM-06 (617) ב: hidden from new businesses; what businesses already got stays */}
        <Card aria-labelledby="template-hidden">
          <CardHeader id="template-hidden" title={detail.hidden ? "מוסתרת מעסקים חדשים" : "מוצעת לעסקים"} />
          <CardBody>
            {canEdit ? (
              <PlatformForm action={setIndustryTemplateHiddenAction} submitLabel={detail.hidden ? "להציע שוב" : "הסתרה מעסקים חדשים"} className="space-y-2">
                <input type="hidden" name="key" value={key} />
                <input type="hidden" name="hidden" value={detail.hidden ? "0" : "1"} />
              </PlatformForm>
            ) : (
              <p className="text-sm text-ink-soft">{detail.hidden ? "התבנית לא מוצעת לעסקים." : "התבנית מוצעת לעסקים."}</p>
            )}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
