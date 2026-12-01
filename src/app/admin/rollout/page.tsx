import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Checkbox, TextareaField, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { canDo } from "@/features/platform/labels";
import { platformReady } from "@/features/platform/queries";
import type { RolloutFlag } from "@/features/platform/templates";
import { setRolloutFlagAction } from "@/features/platform/templates-actions";
import { listRolloutFlags } from "@/features/platform/templates-queries";
import { formatDateTime, formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "דגלי השקה" };

function FlagFields({ flag }: { flag?: RolloutFlag }) {
  return (
    <>
      {flag ? (
        <input type="hidden" name="key" value={flag.key} />
      ) : (
        <TextField label="מפתח" name="key" dir="ltr" required hint="אותיות אנגליות קטנות, ספרות וקו תחתון. הקוד שואל על הדגל לפי המפתח." />
      )}
      <TextField label="תיאור" name="description" maxLength={300} required defaultValue={flag?.description} />
      <TextField label="אחוז העסקים" name="percent" inputMode="numeric" dir="ltr" defaultValue={String(flag?.percent ?? 0)} hint="0 עד 100. עסק שנכנס נשאר בפנים כשמגדילים את האחוז." />
      <Checkbox name="enabled" defaultChecked={flag?.enabled ?? false} label="פעיל" hint="כבוי = כבוי לכולם, גם לרשימת ההכללה." />
      <TextareaField label="תמיד כלולים (מזהי עסקים)" name="allow" dir="ltr" defaultValue={flag?.allow.map((o) => o.id).join("\n")} hint="מזהה בכל שורה, עד 500." />
      <TextareaField label="אף פעם לא כלולים (מזהי עסקים)" name="deny" dir="ltr" defaultValue={flag?.deny.map((o) => o.id).join("\n")} hint="גוברת על האחוז ועל רשימת ההכללה." />
    </>
  );
}

// ADM-06: capability flags rolled out to a share of the businesses. A flag never replaces a plan key: it only gates a
// feature marked as rolling out. Every platform role reads; only the platform owner changes (logged).
export default async function AdminRolloutPage() {
  const me = await platformReady();
  if (!me) return null;
  const list = await listRolloutFlags();
  const canEdit = canDo(me.role, []);

  return (
    <>
      <PageHeader
        title="דגלי השקה"
        description="יכולת חדשה שנפתחת בהדרגה לחלק מהעסקים. הדגל לא מחליף את החבילה: עסק צריך גם את היכולת בחבילה שלו."
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <Card aria-labelledby="rollout-list">
          <CardHeader id="rollout-list" title="הדגלים" />
          {list.flags.length === 0 ? (
            <p className="px-4 py-5 text-ink-soft sm:px-5">עוד אין דגלים.</p>
          ) : (
            <ul className="divide-y divide-line">
              {list.flags.map((flag) => (
                <li key={flag.key} className="space-y-2 px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 font-medium break-words" dir="ltr">
                      {flag.key}
                    </p>
                    <Badge tone={flag.enabled ? "success" : "neutral"}>{flag.enabled ? `פעיל, ${flag.percent}%` : "כבוי"}</Badge>
                  </div>
                  <p className="text-sm break-words text-ink-soft">{flag.description}</p>
                  <p className="text-sm text-ink-soft">
                    {`פתוח עכשיו ל-${formatNumber(flag.on_count)} מתוך ${formatNumber(list.businesses)} עסקים · תמיד: ${flag.allow.length} · אף פעם: ${flag.deny.length} · עודכן ${formatDateTime(flag.updated_at)}`}
                  </p>
                  {canEdit ? (
                    <details>
                      <summary className="cursor-pointer text-sm text-accent-strong underline underline-offset-4">עריכה</summary>
                      <div className="pt-3">
                        <PlatformForm action={setRolloutFlagAction} submitLabel="שמירה">
                          <FlagFields flag={flag} />
                        </PlatformForm>
                      </div>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {canEdit ? (
          <Card aria-labelledby="rollout-new">
            <CardHeader id="rollout-new" title="דגל חדש" />
            <CardBody>
              <PlatformForm action={setRolloutFlagAction} submitLabel="שמירה">
                <FlagFields />
              </PlatformForm>
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
