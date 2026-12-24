import { buttonClasses } from "@/components/ui/button";
import { PDF_FROM_PERSONAL } from "@/features/plans/pdf-quota";

import { customReportExportPath } from "../paths";
import type { DashboardFilters } from "../spec";

type Props = {
  orgId: string;
  reportId: string;
  reportName: string;
  // a dashboard card's filters (owner (861) א), so the file holds what the card shows
  filters?: DashboardFilters;
  // owner (337) א: a plan whose PDF quota is zero offers no PDF ("זמין מחבילת אישית"); the route still refuses
  pdfZero: boolean;
};

/**
 * RPT-04 export: a saved report's Excel (two sheets), CSV (a ZIP of two files) and PDF (the summary, counted in the monthly PDF
 * quota). Shown only to whoever may export (the caller checks; the route and the database judge again). The PDF link has no
 * download attribute, so a refusal (the month's quota, too many this minute) shows as a readable page.
 */
export function CustomReportExportButtons({ orgId, reportId, reportName, filters, pdfZero }: Props) {
  const link = buttonClasses("secondary", "sm");
  return (
    <span className="flex flex-wrap items-center gap-2" role="group" aria-label={`ייצוא הדוח ${reportName}`}>
      <a href={customReportExportPath(orgId, reportId, "xlsx", filters)} className={link} download>
        ייצוא ל-Excel
      </a>
      <a href={customReportExportPath(orgId, reportId, "csv", filters)} className={link} download>
        ייצוא ל-CSV
      </a>
      {pdfZero ? (
        <span className="inline-flex items-center gap-2 text-sm text-ink-soft">
          <span className={link} aria-disabled="true">
            ייצוא ל-PDF
          </span>
          {PDF_FROM_PERSONAL}
        </span>
      ) : (
        <a href={customReportExportPath(orgId, reportId, "pdf", filters)} className={link}>
          ייצוא ל-PDF
        </a>
      )}
    </span>
  );
}
