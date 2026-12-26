"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { recordNpsScoreAction } from "../actions";
import { NPS_GROUP_LABELS, npsGroup, type NpsSummary } from "../nps";
import { npsReportPath } from "../paths";

const SCORES = Array.from({ length: 11 }, (_, i) => 10 - i);

/**
 * RET-03: the customer's latest recommendation score on the contact card, and a quick way to record what the customer
 * said ("על סולם 0 עד 10, כמה סביר שתמליצו עלינו?"). Shown only while the business holds the plan key.
 */
export function NpsScoreCard({
  orgId,
  contactId,
  summary,
  respondedOnText,
  canWrite,
}: {
  orgId: string;
  contactId: string;
  summary: NpsSummary;
  respondedOnText: string | null;
  canWrite: boolean;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(recordNpsScoreAction.bind(null, orgId, contactId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <Card aria-labelledby="nps-card-title" className="print:hidden">
      <CardHeader id="nps-card-title" title="סקר המלצה (NPS)" />
      <CardBody className="space-y-3">
        {summary.score !== null ? (
          <p className="text-md">
            <span className="font-medium">{summary.score} מתוך 10</span>
            <span className="text-ink-soft">
              {" "}
              · {NPS_GROUP_LABELS[npsGroup(summary.score)]}
              {respondedOnText ? ` · ${respondedOnText}` : ""}
              {summary.count > 1 ? ` · ${summary.count} ציונים עד היום` : ""}
            </span>
          </p>
        ) : (
          <p className="text-md text-ink-soft">עוד לא נרשם ציון ללקוח הזה.</p>
        )}
        {summary.due ? <p className="text-sm text-ink-soft">הגיע הזמן לשאול שוב.</p> : null}
        {canWrite ? (
          <form action={formAction} className="flex flex-wrap items-end gap-3" noValidate>
            <SelectField label="ציון שהלקוח נתן היום" name="score" defaultValue={failure?.values?.score ?? ""} error={failure?.fieldErrors?.score} className="w-40">
              <option value="">בחירה</option>
              {SCORES.map((n) => (
                <option key={n} value={String(n)}>
                  {n}
                </option>
              ))}
            </SelectField>
            <SubmitButton pendingText="שומרים…">רישום ציון</SubmitButton>
          </form>
        ) : null}
        <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
        <FormNotice message={state?.ok ? state.message : null} />
        <p className="text-sm">
          <Link href={npsReportPath(orgId)} className="text-accent-strong underline underline-offset-4">
            לדוח סקר ההמלצה
          </Link>
        </p>
      </CardBody>
    </Card>
  );
}
