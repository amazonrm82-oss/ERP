import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PencilIcon } from "@/components/ui/icons";
import { EmptyState } from "@/components/ui/feedback";
import { hideWarningsFor } from "@/features/conversion-map/queries";
import { conditionBuiltinChoices } from "@/features/custom-fields/condition-queries";
import { NumberingProgress } from "@/features/computed-fields/components/numbering-progress";
import { getNumberingRuns } from "@/features/computed-fields/numbering-server";
import type { NumberingRun } from "@/features/computed-fields/numbering";
import { CreateFieldForm, FieldList } from "@/features/custom-fields/components/field-editor";
import { getAiFieldValues, getFieldUsage, listFieldDefinitions } from "@/features/custom-fields/queries";
import { FIELD_OWNER_LABELS, FIELD_OWNERS, isCustomFieldOwner, isFieldOwner, isRecordFieldObject, type FieldOwner } from "@/features/custom-fields/types";
import { customObjectsSettingsPath } from "@/features/custom-objects/paths";
import { getCustomObjectType } from "@/features/custom-objects/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { cn } from "@/lib/cn";
import { paths } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "שדות מותאמים" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function FieldsSettingsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  const requested = firstParam((await searchParams).object);
  // PRD-01 follow-up: products have fields too
  const objectType: FieldOwner = isFieldOwner(requested) ? requested : "lead";
  // FLD-13: a custom object type's fields ('custom:<type id>'), reached from the custom objects settings
  const customType = isCustomFieldOwner(objectType) ? await getCustomObjectType(orgId, objectType.slice("custom:".length)) : null;
  if (isCustomFieldOwner(objectType) && !customType) notFound();
  const ownerLabel = customType ? customType.plural : FIELD_OWNER_LABELS[objectType as keyof typeof FIELD_OWNER_LABELS];
  const editable = isAdminRole(role) && canWrite;
  const [fields, hideWarnings, builtins, usage] = await Promise.all([
    listFieldDefinitions(orgId, objectType, { includeInactive: true }),
    // LEAD-06: hiding a field a lead field's value goes to asks first
    editable && (objectType === "contact" || objectType === "deal") ? hideWarningsFor(orgId, objectType) : Promise.resolve({}),
    // FLD-09: the lists a condition may depend on (statuses, sources, stages, types)
    isRecordFieldObject(objectType) ? conditionBuiltinChoices(orgId, objectType) : Promise.resolve({}),
    // FLD (owner, 9 November 2026): "מחיקה" only for a field nothing uses
    editable ? getFieldUsage(orgId, objectType) : Promise.resolve<Record<string, string[]>>({}),
  ]);
  // FLD-12 (540) ב: the background numbering of existing records, for owners and admins
  const numbering = isAdminRole(role) && fields.some((field) => field.type === "autonumber") ? await getNumberingRuns(orgId) : new Map<string, NumberingRun>();
  // owner (815) ב: the values an AI step wrote into a sensitive field, counted for owners and admins (also read-only)
  const aiValues = isAdminRole(role) ? await getAiFieldValues(orgId, objectType, fields) : {};
  const runs = fields.flatMap((field) => {
    const run = numbering.get(field.id);
    return run ? [{ label: field.label, run }] : [];
  });

  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-soft">
        שדות נוספים שהעסק צריך, למשל תקציב, תחום עניין או מספר חשבון. הם מופיעים בטופס ובכרטיס של כל רשומה מהסוג שנבחר.
      </p>
      <nav aria-label="סוג רשומה" className="flex flex-wrap gap-2">
        {FIELD_OWNERS.map((object) => (
          <Link
            key={object}
            href={`${paths.settingsFields(orgId)}?object=${object}`}
            aria-current={object === objectType ? "page" : undefined}
            className={cn(
              "inline-flex min-h-9 items-center rounded-full border px-3.5 text-sm",
              object === objectType ? "border-accent bg-accent-soft font-semibold text-accent-strong" : "border-line bg-surface hover:bg-canvas",
            )}
          >
            {FIELD_OWNER_LABELS[object]}
          </Link>
        ))}
      </nav>

      {customType ? (
        <p className="text-sm">
          <Link href={customObjectsSettingsPath(orgId)} className="font-medium text-accent underline underline-offset-4">
            חזרה לאובייקטים המותאמים
          </Link>
        </p>
      ) : null}
      <Card aria-labelledby="fields-title">
        <CardHeader id="fields-title" title={`שדות של ${ownerLabel}`} />
        {fields.length === 0 ? (
          <EmptyState icon={<PencilIcon />} title="עוד אין שדות" description="שדה חדש מוסיפים בטופס שלמטה." />
        ) : (
          <FieldList orgId={orgId} objectType={objectType} fields={fields} builtins={builtins} editable={editable} hideWarnings={hideWarnings} usage={usage} aiValues={aiValues} />
        )}
      </Card>

      <NumberingProgress runs={runs} href={`${paths.settingsFields(orgId)}?object=${objectType}`} />

      {editable ? (
        <Card aria-labelledby="new-field-title">
          <CardHeader id="new-field-title" title="שדה חדש" />
          <CardBody>
            <CreateFieldForm key={objectType} orgId={orgId} objectType={objectType} fields={fields} />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
