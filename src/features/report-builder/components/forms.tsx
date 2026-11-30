"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addWidgetAction, createDashboardAction, saveCustomReportAction, updateDashboardAction } from "../actions";
import { SHARE_ROLES, SHARE_ROLE_LABELS, type ShareRole } from "../catalog";
import type { RbSpec } from "../spec";

// review M1 (lead's choice): whoever reads a dashboard reads its reports' settings too
export const SHARED_SPEC_WARNING = "הוספת דוח לדשבורד משותף משתפת גם את ההגדרה שלו, כולל ערכי הסינון.";

// `warning`: said under the roles (the dashboard's share form, review M1)
function RolesFieldset({ current, warning }: { current: ShareRole[]; warning?: string }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-md font-medium">משותף עם</legend>
      <p className="text-sm text-ink-soft">בעלים ומנהלי מערכת רואים תמיד. כל אחד רואה רק את הרשומות שמותר לו לראות.</p>
      {SHARE_ROLES.map((role) => (
        <Checkbox key={role} name="shared_roles" value={role} defaultChecked={current.includes(role)} label={SHARE_ROLE_LABELS[role]} />
      ))}
      {warning ? <p className="text-sm text-ink-soft">{warning}</p> : null}
    </fieldset>
  );
}

/** RPT-04: saves the report on screen (a new one, or the one being edited). */
export function SaveReportForm({ orgId, reportId, spec, name, roles }: { orgId: string; reportId: string | null; spec: RbSpec; name: string; roles: ShareRole[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveCustomReportAction.bind(null, orgId, reportId), null);
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="spec" value={JSON.stringify(spec)} />
      <TextField label="שם הדוח" name="name" required maxLength={80} defaultValue={name} error={state && !state.ok ? state.fieldErrors?.name : undefined} />
      <RolesFieldset current={roles} />
      <FormError message={state && !state.ok && !state.fieldErrors ? state.message : null} />
      <SubmitButton>{reportId ? "שמירת השינויים" : "שמירת הדוח"}</SubmitButton>
    </form>
  );
}

/** RPT-05: a new dashboard. */
export function NewDashboardForm({ orgId }: { orgId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(createDashboardAction.bind(null, orgId), null);
  return (
    <form action={formAction} className="space-y-4">
      <TextField label="שם הדשבורד" name="name" required maxLength={80} error={state && !state.ok ? state.fieldErrors?.name : undefined} />
      <RolesFieldset current={[]} warning={SHARED_SPEC_WARNING} />
      <FormError message={state && !state.ok && !state.fieldErrors ? state.message : null} />
      <SubmitButton>יצירת דשבורד</SubmitButton>
    </form>
  );
}

/** RPT-05: renames a dashboard and sets who sees it. */
export function DashboardSettingsForm({ orgId, dashboardId, name, roles }: { orgId: string; dashboardId: string; name: string; roles: ShareRole[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(updateDashboardAction.bind(null, orgId, dashboardId), null);
  return (
    <form action={formAction} className="space-y-4">
      <TextField label="שם הדשבורד" name="name" required maxLength={80} defaultValue={name} error={state && !state.ok ? state.fieldErrors?.name : undefined} />
      <RolesFieldset current={roles} warning={SHARED_SPEC_WARNING} />
      {roles.length > 0 ? <p className="rounded-md border border-warning bg-warning-soft px-3 py-2 text-md">{SHARED_SPEC_WARNING}</p> : null}
      <FormError message={state && !state.ok && !state.fieldErrors ? state.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}

/** RPT-05: puts a saved report on the dashboard. */
export function AddWidgetForm({
  orgId,
  dashboardId,
  reports,
  shared,
}: {
  orgId: string;
  dashboardId: string;
  reports: Array<{ id: string; name: string }>;
  // the dashboard is shared with a role: its reports' settings go with it (review M1)
  shared: boolean;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(addWidgetAction.bind(null, orgId, dashboardId), null);
  if (reports.length === 0) return <p className="text-md text-ink-soft">אין עדיין דוחות שמורים. שמרו דוח בבונה הדוחות ואז הוסיפו אותו לכאן.</p>;
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      {shared ? <p className="w-full rounded-md border border-warning bg-warning-soft px-3 py-2 text-md">{SHARED_SPEC_WARNING}</p> : null}
      <SelectField label="דוח" name="report_id" className="min-w-56" error={state && !state.ok ? state.fieldErrors?.report_id : undefined}>
        {reports.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="רוחב" name="width" defaultValue="1">
        <option value="1">חצי שורה</option>
        <option value="2">שורה מלאה</option>
      </SelectField>
      <SubmitButton>הוספה לדשבורד</SubmitButton>
      <FormError message={state && !state.ok && !state.fieldErrors ? state.message : null} className="w-full" />
      <FormNotice message={state?.ok ? state.message : null} className="w-full" />
    </form>
  );
}

