"use client";

import { useActionState } from "react";

import { FormError } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { mergeRecordsAction } from "../actions";
import { FIRST_SOURCE_LOCKED_HINT } from "@/features/attribution/first-source-lock";

import { MERGE_FIELDS, type MergeType } from "../fields";
import { mergeChoice } from "../first-source-lock";

type Side = { id: string; title: string; values: Record<string, string | null> };
// locked: keys the caller may not take from the duplicate (SEG-02 / DQL-04), shown read-only, kept
// labels: a row's label worked out from both records (CAP-02's campaign block), else MERGE_FIELDS' label
type Props = { orgId: string; type: MergeType; keep: Side; dup: Side; locked?: readonly string[]; labels?: Readonly<Record<string, string>> };

/** One row per field: which value stays. Only fields that differ are asked about. */
export function MergeForm({ orgId, type, keep, dup, locked = [], labels = {} }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(mergeRecordsAction.bind(null, orgId, type, keep.id, dup.id), null);
  const failure = state && !state.ok ? state : null;
  const fields = MERGE_FIELDS[type].map((f) => ({ key: f.key, label: labels[f.key] ?? f.label }));
  const differing = fields.filter(({ key }) => dup.values[key] !== null && dup.values[key] !== keep.values[key]);
  const same = fields.filter(({ key }) => !differing.some((d) => d.key === key) && keep.values[key] !== null);

  return (
    <form action={formAction} className="space-y-5">
      <FormError message={failure?.message} />
      {differing.length === 0 ? (
        <p className="text-md">אין שדות שונים. כל הפרטים של {keep.title} נשארים.</p>
      ) : (
        <fieldset className="space-y-3">
          <legend className="mb-1 font-semibold">באילו ערכים להשתמש?</legend>
          {differing.map(({ key, label }) => {
            const rule = mergeChoice(key, keep.values[key], locked);
            return (
            <div key={key} role="radiogroup" aria-label={label} className="rounded-lg border border-line p-3">
              <p className="mb-2 text-sm font-medium text-ink-soft">{label}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {(["keep", "merge"] as const).map((choice) => {
                  const value = choice === "keep" ? keep.values[key] : dup.values[key];
                  const checked = choice === rule.choice;
                  const disabled = rule.readOnly && choice === "merge";
                  return (
                    <label key={choice} className={`flex min-h-11 items-start gap-2 rounded-md border border-line px-3 py-2 has-checked:border-accent has-checked:bg-accent-soft ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
                      <input type="radio" name={key} value={choice} defaultChecked={checked} disabled={disabled} className="mt-1 size-4 shrink-0" />
                      <span className="min-w-0 break-words">
                        <span className={value ? undefined : "text-ink-soft"}>{value ? <bdi>{value}</bdi> : "(ריק)"}</span>
                        <span className="block text-xs text-ink-soft">מתוך {choice === "keep" ? keep.title : dup.title}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {rule.readOnly ? <p className="mt-2 text-sm text-ink-soft">{FIRST_SOURCE_LOCKED_HINT}</p> : null}
            </div>
            );
          })}
        </fieldset>
      )}
      {same.length > 0 ? (
        <p className="text-sm text-ink-soft">
          זהים או קיימים רק ברשומה שנשארת: {same.map((f) => f.label).join(", ")}.
        </p>
      ) : null}
      <div className="rounded-lg bg-canvas p-3 text-md">
        <p>
          הרשומה <strong>{keep.title}</strong> נשארת. ההערות, המשימות, הקבצים, התגיות והעסקאות של <strong>{dup.title}</strong> עוברים אליה, והרשומה {dup.title} נמחקת.
        </p>
        <p className="mt-1 text-sm text-ink-soft">אי אפשר לבטל מיזוג. כל הפרטים של הרשומה שנמחקת נשמרים ביומן הביקורת.</p>
      </div>
      {/* FXU-07: it cannot be undone, so it looks like it */}
      <SubmitButton variant="danger" pendingText="ממזגים…">
        מיזוג הרשומות
      </SubmitButton>
    </form>
  );
}
