"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, Label, Select, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { MEMBER_PERMISSIONS } from "@/features/permissions/keys";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { updateCustomRoleAction } from "../actions";
import {
  ACTION_LABELS,
  CUSTOM_ROLE_NAME_MAX,
  OBJECT_LABELS,
  ROLE_OBJECTS,
  SCOPE_LABELS,
  SCOPED_ACTIONS,
  canCreateOption,
  deniableKeys,
  hasRecordScopes,
  customRoleScope,
  scopeOptions,
  type BaseRole,
  type RoleScopes,
} from "../matrix";

type Props = {
  orgId: string;
  roleId: string;
  name: string;
  baseRole: BaseRole;
  scopes: RoleScopes;
  denied: string[];
  canEdit: boolean;
};

/**
 * PRM-03: the matrix of a custom role. Each cell narrows the built-in role; "כמו בתפקיד המקורי" leaves it as the built-in
 * role allows. A screen of 360px scrolls the table inside its card, never the page.
 */
export function RoleMatrixForm({ orgId, roleId, name, baseRole, scopes, denied, canEdit }: Props) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(updateCustomRoleAction.bind(null, orgId, roleId, baseRole), null);
  const failure = state && !state.ok ? state : null;
  const writes = baseRole !== "viewer";
  const actions = writes ? SCOPED_ACTIONS : (["view"] as const);
  const allowed = deniableKeys(baseRole, MEMBER_PERMISSIONS.filter((p) => p.built).map((p) => p.key));
  const keys = MEMBER_PERMISSIONS.filter((p) => allowed.includes(p.key));

  return (
    <form onSubmit={submitWith(dispatch)} className="space-y-6" noValidate>
      <fieldset className="min-w-0 space-y-6" disabled={!canEdit}>
        <TextField label="שם התפקיד" name="name" defaultValue={name} maxLength={CUSTOM_ROLE_NAME_MAX} required error={failure?.fieldErrors?.name} />
        {!hasRecordScopes(baseRole) ? (
          <p className="text-sm text-ink-soft">תפקיד שמשוכפל ממנהל מערכת מצמצם רק פעולות: מנהלי מערכת רואים את כל הרשומות גם ביומן הביקורת, בייצוא המלא ובדוחות הכספים.</p>
        ) : (
        <div>
          <h2 className="mb-1 text-md font-medium">רשומות</h2>
          <p className="mb-3 text-sm text-ink-soft">כל בחירה רק מצמצמת את התפקיד המקורי. אי אפשר לתת כאן יותר ממה שהתפקיד המקורי מרשה.</p>
          <p className="mb-3 text-sm text-ink-soft">
            שימו לב: גם כשעריכה מוגדרת &quot;אין&quot;, אפשר עדיין להוסיף לרשומה הערות וקבצים. התראות של מעקב ותיוג בהערות עדיין לא מצומצמות לפי
            התפקיד המותאם.
          </p>
          {/* one card per record type: readable at 360px, a row of choices from md up (owner-approved browser check, E2E-06) */}
          <div className="space-y-3">
            {ROLE_OBJECTS.map((object) => (
              <fieldset key={object} className="min-w-0 rounded-md border border-line p-3">
                <legend className="px-1 text-sm font-medium">{OBJECT_LABELS[object]}</legend>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  {actions.map((action) => {
                    const current = customRoleScope(scopes, object, action);
                    const options = scopeOptions(baseRole, action);
                    const id = `scope-${object}-${action}`;
                    return (
                      <div key={action} className="min-w-0 space-y-1">
                        <Label htmlFor={id}>{ACTION_LABELS[action]}</Label>
                        <Select
                          id={id}
                          name={`scope:${object}:${action}`}
                          controlSize="sm"
                          className="w-full"
                          defaultValue={current}
                          aria-label={`${ACTION_LABELS[action]} של ${OBJECT_LABELS[object]}`}
                        >
                          <option value="all">{SCOPE_LABELS.all}</option>
                          {options
                            .filter((scope) => scope !== "all")
                            .map((scope) => (
                              <option key={scope} value={scope}>
                                {SCOPE_LABELS[scope]}
                              </option>
                            ))}
                        </Select>
                      </div>
                    );
                  })}
                  {writes && canCreateOption(baseRole) ? (
                    <div className="flex min-w-0 items-end pb-1">
                      <Checkbox name={`create:${object}`} defaultChecked={customRoleScope(scopes, object, "create") === "all"} label={ACTION_LABELS.create} />
                    </div>
                  ) : null}
                </div>
              </fieldset>
            ))}
          </div>
        </div>
        )}
        {writes ? (
          <div className="space-y-2">
            <h2 className="text-md font-medium">פעולות שהתפקיד לא מאפשר</h2>
            <p className="text-sm text-ink-soft">גם אם התפקיד המקורי או הרשאה נוספת מאפשרים אותן.</p>
            {keys.map((key) => (
              <Checkbox key={key.key} name="denied" value={key.key} defaultChecked={denied.includes(key.key)} label={`בלי ${key.label}`} />
            ))}
          </div>
        ) : null}
        <FormError message={failure?.message} />
        <FormNotice message={state?.ok ? state.message : null} />
        {canEdit ? (
          <SubmitButton pending={pending} pendingText="שומרים…">
            שמירה
          </SubmitButton>
        ) : null}
      </fieldset>
    </form>
  );
}
