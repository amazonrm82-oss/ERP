"use client";

import { useState } from "react";

import { buttonClasses } from "@/components/ui/button";
import { SelectField, TextField } from "@/components/ui/field";

import type { ReportFilter } from "../definitions";
import { PERIOD_OPTIONS } from "../period";

type Option = { value: string; label: string };

type Props = {
  filters: ReportFilter[];
  period: { key: string; fromDate: string; toDate: string };
  ownerId: string;
  // "אחראי" unless the report filters by someone else (the meetings report: the organizer)
  ownerLabel?: string;
  owners: Option[];
  pipelineId: string;
  pipelines: Option[];
  // what "no pipeline chosen" means for this report
  pipelineEmptyLabel: string;
  // BRN-02 (544 א): the business's branches (none = no branch filter)
  branchId?: string;
  branches?: Option[];
};

/** A plain GET form: the filters live in the URL, so a report can be bookmarked or shared. */
export function ReportFilters({ filters, period, ownerId, ownerLabel = "אחראי", owners, pipelineId, pipelines, pipelineEmptyLabel, branchId = "", branches = [] }: Props) {
  const [periodKey, setPeriodKey] = useState(period.key);
  // PKG-07: a report of the present state with nothing to choose has no filter bar
  if (filters.length === 0) return null;
  return (
    <form method="get" className="mb-5 flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4" aria-label="סינון הדוח">
      {filters.includes("period") ? (
        <>
          <SelectField label="תקופה" name="period" value={periodKey} onChange={(e) => setPeriodKey(e.target.value)} className="w-44">
            {PERIOD_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SelectField>
          {periodKey === "custom" ? (
            <>
              <TextField label="מתאריך" name="from" type="date" defaultValue={period.fromDate} className="w-40" required />
              <TextField label="עד תאריך" name="to" type="date" defaultValue={period.toDate} className="w-40" required />
            </>
          ) : null}
        </>
      ) : null}
      {filters.includes("owner") ? (
        <SelectField label={ownerLabel} name="owner" defaultValue={ownerId} className="w-44">
          <option value="">כל חברי הצוות</option>
          {owners.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      {filters.includes("pipeline") && pipelines.length > 1 ? (
        <SelectField label="תהליך מכירה" name="pipeline" defaultValue={pipelineId} className="w-44">
          <option value="">{pipelineEmptyLabel}</option>
          {pipelines.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      {filters.includes("branch") && branches.length > 0 ? (
        <SelectField label="סניף" name="branch" defaultValue={branchId} className="w-44">
          <option value="">כל הסניפים</option>
          {branches.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      <button type="submit" className={buttonClasses("secondary", "md")}>
        הצגה
      </button>
    </form>
  );
}
