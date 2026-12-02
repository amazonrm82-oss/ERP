"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, Select, TextField } from "@/components/ui/field";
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
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-start text-ink-soft">
                  <th scope="col" className="py-2 pe-3 text-start font-medium">
                    סוג רשומה
                  </th>
                  {actions.map((action) => (
                    <th key={action} scope="col" className="px-2 py-2 text-start font-medium">
                      {ACTION_LABELS[action]}
                    </th>
                  ))}
                  {writes ? (
                    <th scope="col" className="px-2 py-2 text-start font-medium">
                      {ACTION_LABELS.create}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ROLE_OBJECTS.map((object) => (
                  <tr key={object}>
                    <th scope="row" className="py-2 pe-3 text-start font-medium">
                      {OBJECT_LABELS[object]}
                    </th>
                    {actions.map((action) => {
                      const current = customRoleScope(scopes, object, action);
                      const options = scopeOptions(baseRole, action);
                      return (
                        <td key={action} className="px-2 py-2">
                          <Select
                            name={`scope:${object}:${action}`}
                            controlSize="sm"
                            className="w-40"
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
                        </td>
                      );
                    })}
                    {writes && canCreateOption(baseRole) ? (
                      <td className="px-2 py-2">
                        <Checkbox name={`create:${object}`} defaultChecked={customRoleScope(scopes, object, "create") === "all"} label="מותר" />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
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
