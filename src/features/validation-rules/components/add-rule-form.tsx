"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FieldObject } from "@/features/custom-fields/types";
import type { FormState } from "@/lib/action-result";

import { addValidationRuleAction } from "../actions";
import { VALIDATION_MESSAGE_MAX, VALIDATION_OP_LABELS, VALIDATION_PARTS_MAX, type FieldChoice, type ValidationOp } from "../rules";

type Row = { id: number; field: string; op: string };

/** FLD-11: a new rule: the record type, up to five conditions that must all hold, and the message shown when they do. */
export function AddValidationRuleForm({
  orgId,
  choices,
  typeLabels,
}: {
  orgId: string;
  choices: Record<FieldObject, FieldChoice[]>;
  typeLabels: Record<FieldObject, string>;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(addValidationRuleAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const [objectType, setObjectType] = useState<FieldObject>((failure?.values?.object_type as FieldObject | undefined) ?? "deal");
  const list = choices[objectType];
  const [next, setNext] = useState(1);
  const [rows, setRows] = useState<Row[]>([{ id: 0, field: list[0]?.key ?? "", op: list[0]?.ops[0] ?? "" }]);
  const update = (id: number, patch: Partial<Row>) => setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  const changeType = (type: FieldObject) => {
    setObjectType(type);
    const first = choices[type][0];
    setRows([{ id: next, field: first?.key ?? "", op: first?.ops[0] ?? "" }]);
    setNext(next + 1);
  };

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <SelectField label="על איזה סוג רשומה" name="object_type" value={objectType} onChange={(event) => changeType(event.target.value as FieldObject)} className="sm:max-w-xs">
        {(Object.keys(typeLabels) as FieldObject[]).map((type) => (
          <option key={type} value={type}>
            {typeLabels[type]}
          </option>
        ))}
      </SelectField>
      <input type="hidden" name="parts" value={rows.length} />
      <fieldset className="space-y-3">
        <legend className="mb-2 text-md font-medium text-ink">השמירה נחסמת כאשר</legend>
        {rows.map((row, index) => {
          const choice = list.find((item) => item.key === row.field) ?? list[0];
          if (!choice) return null;
          const op = (choice.ops as string[]).includes(row.op) ? (row.op as ValidationOp) : choice.ops[0];
          const error = errors[`part_${index}`];
          return (
            <div key={row.id} className="space-y-2 rounded-md border border-line p-3">
              {index > 0 ? <p className="text-sm font-medium text-ink-soft">וגם</p> : null}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <SelectField label="שדה" name={`field_${index}`} value={choice.key} onChange={(event) => update(row.id, { field: event.target.value, op: "" })}>
                  {list.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </SelectField>
                <SelectField label="תנאי" name={`op_${index}`} value={op} onChange={(event) => update(row.id, { op: event.target.value })}>
                  {choice.ops.map((item) => (
                    <option key={item} value={item}>
                      {VALIDATION_OP_LABELS[item]}
                    </option>
                  ))}
                </SelectField>
                {op === "filled" || op === "empty" ? null : op === "gt" || op === "lt" ? (
                  <TextField
                    key={`${row.id}-${choice.key}-number`}
                    label={choice.value === "money" ? "סכום (₪)" : "מספר"}
                    name={`text_${index}`}
                    inputMode="decimal"
                    dir="ltr"
                    autoComplete="off"
                    required
                  />
                ) : op === "in" ? (
                  <fieldset key={`${row.id}-${choice.key}-in`} className="space-y-1">
                    <legend className="mb-1.5 text-sm font-medium">ערכים</legend>
                    {choice.options.length === 0 ? <p className="text-sm text-ink-soft">אין ערכים לבחירה.</p> : null}
                    {choice.options.map((option) => (
                      <label key={option.value} className="flex min-h-9 items-center gap-2 text-md">
                        <input type="checkbox" name={`value_${index}`} value={option.value} className="size-4.5 accent-accent" />
                        {option.label}
                      </label>
                    ))}
                  </fieldset>
                ) : (
                  <SelectField key={`${row.id}-${choice.key}-one`} label="ערך" name={`value_${index}`}>
                    {choice.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </SelectField>
                )}
              </div>
              {error ? (
                <p className="text-sm text-danger" role="alert">
                  {error}
                </p>
              ) : null}
              {rows.length > 1 ? (
                <Button variant="ghost" size="sm" onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>
                  הסרת התנאי
                </Button>
              ) : null}
            </div>
          );
        })}
        {rows.length < VALIDATION_PARTS_MAX ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setRows((current) => [...current, { id: next, field: list[0]?.key ?? "", op: list[0]?.ops[0] ?? "" }]);
              setNext(next + 1);
            }}
          >
            הוספת תנאי
          </Button>
        ) : null}
      </fieldset>
      <TextareaField
        label="ההודעה שתופיע למי שמנסה לשמור"
        name="message"
        rows={2}
        maxLength={VALIDATION_MESSAGE_MAX}
        required
        defaultValue={failure?.values?.message}
        hint={`עד ${VALIDATION_MESSAGE_MAX} תווים, בשורה אחת. למשל: "אי אפשר לסגור עסקה בלי סכום".`}
        error={errors.message}
      />
      <FormError message={failure && Object.keys(errors).length === 0 ? failure.message : null} />
      <SubmitButton pendingText="מוסיפים…">הוספת כלל</SubmitButton>
    </form>
  );
}
