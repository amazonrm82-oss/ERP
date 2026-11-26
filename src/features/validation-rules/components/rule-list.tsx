import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import type { BuiltinChoices } from "@/features/custom-fields/conditions";
import type { FieldDefinition, FieldObject } from "@/features/custom-fields/types";

import { deleteValidationRuleAction, setValidationRuleActiveAction } from "../actions";
import { describeRule, ruleReminder, type ValidationRule } from "../rules";

/**
 * FLD-11: the rules of one record type. Owners and admins switch them off and on (on needs the plan) and delete them;
 * `switchOn` false = the plan lacks the key, so only switching off and deleting are offered.
 */
export function ValidationRuleList({
  orgId,
  objectType,
  rules,
  definitions,
  builtins,
  editable,
  switchOn,
}: {
  orgId: string;
  objectType: FieldObject;
  rules: ValidationRule[];
  definitions: FieldDefinition[];
  builtins: BuiltinChoices;
  editable: boolean;
  switchOn: boolean;
}) {
  return (
    <ol className="divide-y divide-line">
      {rules.map((rule) => {
        const text = describeRule(rule, objectType, definitions, builtins);
        const reminder = ruleReminder(rule, definitions);
        return (
          <li key={`${rule.id}-${rule.isActive}`} className="space-y-1.5 px-4 py-3 sm:px-5">
            <p className="break-words text-md font-medium text-ink">{rule.message}</p>
            <p className="break-words text-sm text-ink-soft">{text}</p>
            {reminder ? <p className="text-sm text-ink">{reminder}</p> : null}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {rule.isActive ? null : <Badge>כבוי</Badge>}
              {reminder ? <Badge tone="warning">לא נבדק</Badge> : null}
              {editable && (rule.isActive || switchOn) ? (
                <ActionButton action={setValidationRuleActiveAction.bind(null, orgId, rule.id, !rule.isActive)} pendingText="מעדכנים…" variant="ghost" srLabel={rule.message}>
                  {rule.isActive ? "כיבוי" : "הפעלה"}
                </ActionButton>
              ) : null}
              {editable ? (
                <ActionButton
                  action={deleteValidationRuleAction.bind(null, orgId, rule.id)}
                  pendingText="מוחקים…"
                  variant="danger-ghost"
                  srLabel={rule.message}
                  confirm="למחוק את הכלל? שמירות שהוא חסם יעברו מעכשיו."
                >
                  מחיקה
                </ActionButton>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
