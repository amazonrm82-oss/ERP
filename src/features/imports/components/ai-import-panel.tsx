"use client";

import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, Select } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";
import { suggestImportAction } from "@/features/ai/import-actions";
import { AI_IMPORT_TEXTS, IMPORT_AI_MAX, importBlockedColumns, type ImportAiColumn, type ImportAiTarget, type SensitiveField } from "@/features/ai/import-ai";
import { AI_TEXTS } from "@/features/ai/texts";

import {
  applyImportFixes,
  detectDateOrder,
  fixDate,
  fixIsraeliPhone,
  IMPORT_FIX_LABELS,
  splitFullName,
  trimCell,
  type ColumnFix,
  type DateOrder,
  type ImportFix,
  type SheetShape,
} from "../ai-fixes";
import type { ImportEntityKey } from "../fields";

type Props = {
  orgId: string;
  entity: ImportEntityKey;
  sheet: SheetShape;
  mapping: string[];
  // the fields the wizard offers now
  targets: ImportAiTarget[];
  // custom fields marked sensitive (PRK-01, "cf:<key>" and label): their columns are never sent
  sensitiveFields: SensitiveField[];
  onApply: (sheet: SheetShape, mapping: string[]) => void;
};

// a suggestion as the person edits it: the field (editable), whether the mapping and the fix are kept, and the fix's
// own choices (a split of a column written last name first; the order of an ambiguous date column)
type Row = ImportAiColumn & { keepTarget: boolean; keepFix: boolean; lastFirst: boolean; dateOrder: DateOrder | null };

function example(fix: ImportFix, cells: string[], row: Row): { before: string; after: string } | null {
  const before = cells.find((c) => c.trim() !== "");
  if (before === undefined) return null;
  if (fix === "trim") return { before, after: trimCell(before) };
  if (fix === "phone_il") return { before, after: fixIsraeliPhone(before) };
  if (fix === "date") {
    const detected = detectDateOrder(cells);
    const order = row.dateOrder ?? (detected === "ambiguous" ? null : detected);
    return { before, after: order ? fixDate(before, order) : before };
  }
  const [first, last] = splitFullName(before, row.lastFirst);
  return { before, after: `${first} | ${last}` };
}

/**
 * AIX-02 "ייבוא חכם": in the mapping step, an optional AI suggestion for a messy file. The person may mark columns as
 * sensitive (never sent); columns mapped to a sensitive field, or whose header names something medical, are marked and
 * never sent whatever is ticked (the server judges it again). The screen says the header row and up to 20 sample rows go
 * to the AI service. The answer is a mapping (only fields this wizard offers) and fixes from a closed list, each with an
 * example. Only what stays ticked is applied: the fixes run here, in the browser, on every row (imports/ai-fixes.ts),
 * the mapping is filled, and the person checks it before the usual preview and duplicate check.
 */
export function AiImportPanel({ orgId, entity, sheet, mapping, targets, sensitiveFields, onApply }: Props) {
  const [sensitive, setSensitive] = useState<Set<number>>(new Set());
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = (key: string | null) => targets.find((t) => t.key === key)?.label ?? "";
  const sensitiveSet = new Set(sensitiveFields.map((f) => f.key));
  const blocked = new Set(importBlockedColumns(sheet.headers.slice(0, IMPORT_AI_MAX.columns), mapping, sensitiveFields));
  const offered = targets.filter((t) => !sensitiveSet.has(t.key));

  function suggest() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await suggestImportAction(orgId, {
        entity,
        headers: sheet.headers.slice(0, IMPORT_AI_MAX.columns),
        rows: sheet.rows.slice(0, IMPORT_AI_MAX.rows).map((row) => row.slice(0, IMPORT_AI_MAX.columns).map((cell) => cell.slice(0, IMPORT_AI_MAX.cell))),
        targets: offered,
        sensitive: [...new Set([...sensitive, ...blocked])],
        mapping: mapping.slice(0, IMPORT_AI_MAX.columns).map((m) => m.slice(0, 80)),
      });
      if (result.ok && result.data) {
        const next = result.data.columns.map((c) => ({ ...c, keepTarget: c.target !== null, keepFix: c.fix !== null, lastFirst: false, dateOrder: null }));
        setRows(next);
        if (next.length === 0) setNotice(AI_IMPORT_TEXTS.none);
      } else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  function apply() {
    if (!rows) return;
    const fixes: ColumnFix[] = rows
      .filter((r) => r.keepFix && r.fix)
      .map((r) => ({ column: r.column, fix: r.fix!, lastFirst: r.lastFirst, ...(r.dateOrder ? { dateOrder: r.dateOrder } : {}) }));
    const { sheet: fixed, splits, ambiguousDates } = applyImportFixes(sheet, fixes);
    const next = Array.from({ length: fixed.headers.length }, (_, i) => mapping[i] ?? "");
    const assign = (column: number, target: string) => {
      for (let i = 0; i < next.length; i += 1) if (next[i] === target) next[i] = "";
      next[column] = target;
    };
    for (const r of rows) if (r.keepTarget && r.target && offered.some((t) => t.key === r.target)) assign(r.column, r.target);
    for (const split of splits) {
      // the full name column's own mapping steps aside for the two new columns
      if (next[split.column] === "full_name") next[split.column] = "";
      assign(split.first, "first_name");
      assign(split.last, "last_name");
    }
    onApply(fixed, next);
    setRows(null);
    const left = ambiguousDates.map((c) => sheet.headers[c] ?? "").join(", ");
    setNotice(left ? `${AI_IMPORT_TEXTS.applied} ${AI_IMPORT_TEXTS.ambiguousLeft(left)}` : AI_IMPORT_TEXTS.applied);
  }

  const toggleSensitive = (index: number, on: boolean) =>
    setSensitive((s) => {
      const copy = new Set(s);
      if (on) copy.add(index);
      else copy.delete(index);
      return copy;
    });
  const update = (index: number, change: Partial<Row>) => setRows((rs) => (rs ? rs.map((r, i) => (i === index ? { ...r, ...change } : r)) : rs));
  // delta review 6: every row, as the apply reads it, so the example and the applied order agree
  const columnCells = (column: number) => sheet.rows.map((row) => row[column] ?? "");

  return (
    <section aria-labelledby="ai-import-title" className="space-y-3 rounded-lg border border-line bg-surface p-4 sm:p-5">
      <h3 id="ai-import-title" className="flex items-center gap-2 font-semibold">
        <BoltIcon aria-hidden="true" className="size-4" />
        {AI_IMPORT_TEXTS.title}
      </h3>
      <p className="text-sm text-ink-soft">{AI_IMPORT_TEXTS.intro}</p>
      <p className="text-sm">{AI_IMPORT_TEXTS.privacy}</p>
      <details className="text-sm" open={blocked.size > 0}>
        <summary className="min-h-11 cursor-pointer content-center font-medium">{AI_IMPORT_TEXTS.sensitiveTitle}</summary>
        {blocked.size > 0 ? <p className="text-ink-soft">{AI_IMPORT_TEXTS.sensitiveAuto}</p> : null}
        <ul className="mt-2 space-y-1">
          {sheet.headers.slice(0, IMPORT_AI_MAX.columns).map((header, index) => (
            <li key={index} className="min-w-0 break-words">
              <Checkbox
                label={AI_IMPORT_TEXTS.sensitive(header)}
                checked={blocked.has(index) || sensitive.has(index)}
                disabled={blocked.has(index)}
                onChange={(event) => toggleSensitive(index, event.target.checked)}
              />
            </li>
          ))}
        </ul>
      </details>
      <Button variant="secondary" size="sm" onClick={suggest} loading={pending} disabled={pending}>
        {pending ? AI_IMPORT_TEXTS.pending : AI_IMPORT_TEXTS.button}
      </Button>
      <FormError message={error} />
      <FormNotice message={notice} />
      {rows && rows.length > 0 ? (
        <div aria-live="polite" className="space-y-3 border-t border-line pt-3">
          <p>
            <Badge tone="accent">{AI_IMPORT_TEXTS.note}</Badge>
          </p>
          <ul className="space-y-3">
            {rows.map((row, i) => {
              const header = sheet.headers[row.column] ?? "";
              const cells = columnCells(row.column);
              const sample = row.fix ? example(row.fix, cells, row) : null;
              const ambiguous = row.fix === "date" && detectDateOrder(cells) === "ambiguous";
              return (
                <li key={row.column} className="min-w-0 space-y-2 break-words">
                  {row.target ? (
                    <div className="space-y-1">
                      <Checkbox label={AI_IMPORT_TEXTS.mapTo(header, label(row.target))} checked={row.keepTarget} onChange={(event) => update(i, { keepTarget: event.target.checked })} />
                      {row.keepTarget ? (
                        <Select aria-label={`שדה לעמודה ${header}`} className="ms-8 max-w-xs" value={row.target} onChange={(event) => update(i, { target: event.target.value })}>
                          {offered.map((t) => (
                            <option key={t.key} value={t.key}>
                              {t.label}
                            </option>
                          ))}
                        </Select>
                      ) : null}
                    </div>
                  ) : null}
                  {row.fix ? (
                    <div className="space-y-1">
                      <Checkbox
                        label={AI_IMPORT_TEXTS.fix(header, IMPORT_FIX_LABELS[row.fix])}
                        hint={sample ? AI_IMPORT_TEXTS.example(sample.before, sample.after) : undefined}
                        checked={row.keepFix}
                        onChange={(event) => update(i, { keepFix: event.target.checked })}
                      />
                      {row.keepFix && row.fix === "split_name" ? (
                        <Checkbox className="ms-8" label={AI_IMPORT_TEXTS.lastFirst} checked={row.lastFirst} onChange={(event) => update(i, { lastFirst: event.target.checked })} />
                      ) : null}
                      {row.keepFix && ambiguous ? (
                        <div className="ms-8 space-y-1 text-sm">
                          <p className="text-ink-soft">{AI_IMPORT_TEXTS.ambiguousDate}</p>
                          <Select
                            aria-label={`סדר התאריך בעמודה ${header}`}
                            className="max-w-xs"
                            value={row.dateOrder ?? ""}
                            onChange={(event) => update(i, { dateOrder: event.target.value === "dmy" || event.target.value === "mdy" ? event.target.value : null })}
                          >
                            <option value="">{AI_IMPORT_TEXTS.dateKeep}</option>
                            <option value="dmy">{AI_IMPORT_TEXTS.dateDmy}</option>
                            <option value="mdy">{AI_IMPORT_TEXTS.dateMdy}</option>
                          </Select>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Button size="sm" onClick={apply} disabled={!rows.some((r) => r.keepTarget || r.keepFix)}>
            {AI_IMPORT_TEXTS.apply}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
