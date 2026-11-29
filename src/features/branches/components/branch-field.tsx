import { SelectField } from "@/components/ui/field";

import { branchChoices, type BranchOption } from "../model";

/**
 * BRN-01: the branch of a lead, deal, meeting or document ("" = none). Shown only while the plan holds `branches` and
 * the business has an active branch (BranchPicker.pick); a form without it never changes a stored branch. A new record
 * left without a branch takes its owner's default branch in the database.
 */
export function BranchField({
  options,
  value,
  error,
  hint,
  className = "sm:max-w-xs",
}: {
  options: readonly BranchOption[];
  value: string;
  error?: string;
  hint?: string;
  className?: string;
}) {
  return (
    <SelectField key={`branch-${value}`} label="סניף" name="branch_id" defaultValue={value} error={error} hint={hint} className={className}>
      <option value="">בלי סניף</option>
      {branchChoices(options, value || null).map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.label}
        </option>
      ))}
    </SelectField>
  );
}
