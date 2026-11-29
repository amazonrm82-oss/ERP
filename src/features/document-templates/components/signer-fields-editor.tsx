"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";

import type { DocumentRecordType } from "../fields";
import {
  nextSignerKey,
  SIGNER_BUILTIN_LABELS,
  SIGNER_BUILTIN_TARGETS,
  SIGNER_CONTACT_PREFIX,
  SIGNER_FIELD_KIND_LABELS,
  SIGNER_FIELD_KINDS,
  SIGNER_FIELDS_MAX,
  SIGNER_LABEL_MAX,
  signerFieldsFrom,
  targetCustomFields,
  type SignerCustomField,
  type SignerField,
  type SignerFieldKind,
} from "../signer-fields";

type Row = { key: string; kind: SignerFieldKind; label: string; required: boolean; options: string; target: string };

const toRow = (field: SignerField): Row => ({
  key: field.key,
  kind: field.kind,
  label: field.label,
  required: field.required,
  options: (field.options ?? []).join("\n"),
  target: field.target ?? "",
});

function toField(row: Row): SignerField {
  const field: SignerField = { key: row.key, kind: row.kind, label: row.label.trim(), required: row.required };
  if (row.kind === "choice") field.options = [...new Set(row.options.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
  if (row.target) field.target = row.target;
  return field;
}

function initialRows(initial: SignerField[], failed: string | undefined): Row[] {
  if (failed !== undefined) {
    try {
      return signerFieldsFrom(JSON.parse(failed)).map(toRow);
    } catch {
      return initial.map(toRow);
    }
  }
  return initial.map(toRow);
}

/**
 * SGN-05: the fields the signer fills in when signing (an ID number, an address, a date, checkboxes, a choice), each with
 * where its value goes on the record. The list travels as JSON in the hidden field `signer_fields`; the database judges it.
 */
export function SignerFieldsEditor({
  recordType,
  initial,
  failed,
  custom,
  contact,
  error,
}: {
  recordType: DocumentRecordType;
  initial: SignerField[];
  // the posted JSON after a failed save
  failed?: string;
  custom: SignerCustomField[];
  // (537) ב: on a deal template, the deal's contact: the business's word for it and its custom fields
  contact?: ContactTargets;
  error?: string;
}) {
  const [rows, setRows] = useState<Row[]>(() => initialRows(initial, failed));
  const choicesOf = (kind: SignerFieldKind) => targetChoices(recordType, kind, custom, contact);
  const change = (index: number, patch: Partial<Row>) =>
    setRows((current) =>
      current.map((row, i) => {
        if (i !== index) return row;
        const next = { ...row, ...patch };
        // a new kind keeps the target only when it may still take it
        if (patch.kind && !choicesOf(next.kind).some((choice) => choice.value === next.target)) next.target = "";
        return next;
      }),
    );

  return (
    <fieldset className="space-y-3 rounded-md border border-line px-3 py-3">
      <legend className="px-1 text-md font-medium text-ink">שדות שהחותם ממלא</legend>
      <p className="text-sm text-ink-soft">
        הלקוח ממלא אותם בדף החתימה, והם נשמרים עם החתימה ומודפסים במסמך החתום. ערך שנבחר לו שדה ברשומה נכנס אליה רק כשהשדה ברשומה ריק: ערך שכבר קיים
        לא מוחלף.
      </p>
      <input type="hidden" name="signer_fields" value={JSON.stringify(rows.map(toField))} />
      {rows.length === 0 ? <p className="text-sm text-ink-soft">אין שדות. החותם ימלא רק שם וחתימה.</p> : null}
      <ol className="space-y-3">
        {rows.map((row, index) => (
          <li key={row.key} className="space-y-2 rounded-md bg-canvas p-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <TextField
                label="שם השדה"
                value={row.label}
                maxLength={SIGNER_LABEL_MAX}
                required
                onChange={(event) => change(index, { label: event.currentTarget.value })}
              />
              <SelectField label="סוג" value={row.kind} onChange={(event) => change(index, { kind: event.currentTarget.value as SignerFieldKind })}>
                {SIGNER_FIELD_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {SIGNER_FIELD_KIND_LABELS[kind]}
                  </option>
                ))}
              </SelectField>
            </div>
            {row.kind === "choice" ? (
              <TextareaField
                label="האפשרויות"
                rows={3}
                value={row.options}
                hint="כל אפשרות בשורה, 2 עד 20."
                onChange={(event) => change(index, { options: event.currentTarget.value })}
              />
            ) : null}
            <SelectField label="נכנס לרשומה בשדה" value={row.target} onChange={(event) => change(index, { target: event.currentTarget.value })}>
              {choicesOf(row.kind).map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </SelectField>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Checkbox
                label={row.kind === "checkbox" ? "חובה לסמן" : "חובה למלא"}
                checked={row.required}
                onChange={(event) => change(index, { required: event.currentTarget.checked })}
              />
              <Button type="button" size="sm" variant="danger-ghost" onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>
                הסרה
                <span className="sr-only">: {row.label || "שדה"}</span>
              </Button>
            </div>
          </li>
        ))}
      </ol>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {rows.length < SIGNER_FIELDS_MAX ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setRows((current) => [...current, { key: nextSignerKey(current), kind: "text", label: "", required: false, options: "", target: "" }])}
        >
          הוספת שדה
        </Button>
      ) : null}
    </fieldset>
  );
}

export type ContactTargets = { word: string; custom: SignerCustomField[] };

/**
 * "Only on the document", then the record's built-in columns the kind may fill, then its suitable custom fields; on a deal
 * template also the deal's contact's (SGN-05 (537) ב, targets "contact:...").
 */
function targetChoices(type: DocumentRecordType, kind: SignerFieldKind, custom: SignerCustomField[], contact?: ContactTargets): { value: string; label: string }[] {
  const own = (on: DocumentRecordType, fields: SignerCustomField[], prefix: string, word: string) => [
    ...(SIGNER_BUILTIN_TARGETS[on][kind] ?? []).map((column) => ({ value: `${prefix}${column}`, label: `${word}${SIGNER_BUILTIN_LABELS[column] ?? column}` })),
    ...targetCustomFields(kind, fields).map((field) => ({ value: `${prefix}cf:${field.key}`, label: `${word}${field.label}` })),
  ];
  return [
    { value: "", label: "רק במסמך" },
    ...own(type, custom, "", ""),
    ...(type === "deal" && contact ? own("contact", contact.custom, SIGNER_CONTACT_PREFIX, `${contact.word}: `) : []),
  ];
}
