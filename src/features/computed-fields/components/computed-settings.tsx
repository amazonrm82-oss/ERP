import { SelectField, TextareaField, TextField } from "@/components/ui/field";

import type { FieldDefinition, FieldObject, FieldType } from "@/features/custom-fields/types";

import {
  AUTONUMBER_PREFIX_MAX,
  FORMULA_FORMAT_LABELS,
  FORMULA_FORMATS,
  formulaFields,
  keysToLabels,
  rollupOf,
  ROLLUPS,
  type ComputedConfig,
} from "../config";
import { AUTONUMBER_EXISTING_NOTE } from "../numbering";

type Props = {
  type: FieldType;
  objectType: FieldObject;
  // the record type's fields (a formula names them by label)
  fields: FieldDefinition[];
  // the stored settings (edit form); absent on the add form
  current?: ComputedConfig | null;
  // after a failed submit
  values?: Record<string, string>;
  errors?: Record<string, string>;
};

/** FLD-12: the settings of a formula, a roll-up or a running number, in the field forms (inputs computed_*). */
export function ComputedSettings({ type, objectType, fields, current, values, errors = {} }: Props) {
  if (type === "formula") {
    const names = formulaFields(objectType, fields);
    const stored = current?.kind === "formula" ? current : null;
    return (
      <div className="space-y-3">
        <TextareaField
          label="הנוסחה"
          name="computed_expression"
          rows={3}
          required
          dir="auto"
          defaultValue={values?.computed_expression ?? (stored ? keysToLabels(stored.expression, names) : "")}
          error={errors.computed_expression}
          hint="שמות שדות בתוך סוגריים מסולסלים, למשל {מחיר} * {כמות}. אפשר + - * / וסוגריים, round(x, ספרות), days(מתאריך, עד תאריך), if_empty(x, y) ו-today(). שדה ריק נותן תוצאה ריקה."
        />
        {names.length > 0 ? (
          <p className="text-sm text-ink-soft">
            שדות שאפשר להשתמש בהם:{" "}
            {names.map((field, index) => (
              <span key={field.key}>
                {index > 0 ? ", " : ""}
                <span dir="auto">{`{${field.label}}`}</span>
              </span>
            ))}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label="הצגת התוצאה" name="computed_format" defaultValue={values?.computed_format ?? stored?.format ?? "number"} error={errors.computed_format}>
            {FORMULA_FORMATS.map((format) => (
              <option key={format} value={format}>
                {FORMULA_FORMAT_LABELS[format]}
              </option>
            ))}
          </SelectField>
          <SelectField label="ספרות אחרי הנקודה" name="computed_decimals" defaultValue={values?.computed_decimals ?? String(stored?.decimals ?? 0)} error={errors.computed_decimals} hint="סכום בשקלים מוצג תמיד עם אגורות.">
            {[0, 1, 2, 3, 4].map((digits) => (
              <option key={digits} value={digits}>
                {digits}
              </option>
            ))}
          </SelectField>
        </div>
        <p className="text-sm text-ink-soft">התוצאה מחושבת משדות הרשומה עצמה. היא נשמרת ומתעדכנת ברקע, כך שאפשר למיין ולסנן רשימה לפיה. ערך שמחכה לעדכון ממוין כריק לזמן קצר.</p>
      </div>
    );
  }
  if (type === "rollup") {
    const stored = current?.kind === "rollup" ? current.rollup : "";
    return (
      <div className="space-y-2">
        <SelectField label="מה לסכם" name="computed_rollup" required defaultValue={values?.computed_rollup ?? stored} error={errors.computed_rollup}>
          <option value="">בחירה</option>
          {ROLLUPS[objectType].map((rollup) => (
            <option key={rollup.key} value={rollup.key}>
              {rollup.label}
            </option>
          ))}
        </SelectField>
        <p className="text-sm text-ink-soft">מחושב בכל פעם שמציגים את הרשומה. כל אחד רואה את הסיכום של הרשומות שמותר לו לראות. מי שרואה את כל הרשומות בעסק (בעלים, מנהל מערכת, או כשכולם רואים הכול) יכול גם למיין ולסנן לפיו.</p>
      </div>
    );
  }
  if (type === "autonumber") {
    const stored = current?.kind === "autonumber" ? current : null;
    return (
      <div className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="קידומת (לא חובה)"
            name="computed_prefix"
            maxLength={AUTONUMBER_PREFIX_MAX}
            autoComplete="off"
            placeholder="למשל: ל-"
            defaultValue={values?.computed_prefix ?? stored?.prefix ?? ""}
            error={errors.computed_prefix}
          />
          {stored ? (
            <p className="text-md">
              <span className="block text-sm font-medium">המספר הראשון</span>
              {stored.start}
            </p>
          ) : (
            <TextField
              label="המספר הראשון"
              name="computed_start"
              inputMode="numeric"
              dir="ltr"
              autoComplete="off"
              defaultValue={values?.computed_start ?? "1"}
              error={errors.computed_start}
              hint="אי אפשר לשנות אחרי שמוסיפים את השדה."
            />
          )}
        </div>
        <p className="text-sm text-ink-soft">
          כל רשומה חדשה מקבלת את המספר הבא, ואף אחד לא יכול לשנות אותו. מספר של רשומה שנמחקה לא חוזר.
        </p>
        {stored ? null : <p className="text-sm text-ink-soft">{AUTONUMBER_EXISTING_NOTE}</p>}
      </div>
    );
  }
  return null;
}

/** One line about a computed field's settings, for the fields list. */
export function computedSummary(field: FieldDefinition, objectType: FieldObject, fields: FieldDefinition[]): string | null {
  const config = field.computed;
  if (!config) return null;
  if (config.kind === "formula") return `נוסחה: ${keysToLabels(config.expression, formulaFields(objectType, fields))}`;
  if (config.kind === "rollup") return `מסכם: ${rollupOf(objectType, config.rollup)?.label ?? config.rollup}`;
  return `מספור רץ מ-${config.start}${config.prefix ? `, עם הקידומת ${config.prefix}` : ""}`;
}
