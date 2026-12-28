import { AdReportView } from "@/features/ad-report-links/components/ad-report-view";
import { formatDate, formatMoney, formatNumber, zonedIso } from "@/lib/format";

import type { PublicAgencyReport } from "../public";

const day = (date: string) => formatDate(zonedIso(date, "12:00:00"));

/**
 * CHN-02: the monthly report as stored when it was made: the month's headline numbers (leads, relevant leads, won deals and
 * money, and, when the snapshot holds costs, the return on ad spend), then ADS-06's tables. Numbers and marketing labels only.
 */
export function AgencyReportView({ report, showExpiry = true }: { report: PublicAgencyReport; showExpiry?: boolean }) {
  const costs = report.costsShown ? report.totals.costs : undefined;
  return (
    <div className="space-y-6">
      {report.approvedOn ? <p className="text-sm text-ink-soft">אושר לשליחה ב-{day(report.approvedOn)}.</p> : null}
      {costs ? (
        <section aria-labelledby="agency-roas" className="rounded-lg border border-line bg-surface px-4 py-3">
          <h2 id="agency-roas" className="text-sm text-ink-soft">
            החזר על הוצאות הפרסום (ROAS)
          </h2>
          <p className="mt-1 text-lg font-semibold">
            {report.roas === null ? "—" : `${formatNumber(report.roas)} ש"ח על כל שקל`}
          </p>
          <p className="mt-1 text-sm text-ink-soft">
            הכנסה מעסקאות שנסגרו {formatMoney(report.totals.revenue)}, הוצאות פרסום {costs.cost === null ? "—" : formatMoney(costs.cost)}.
          </p>
        </section>
      ) : null}
      <AdReportView report={report} showExpiry={showExpiry} />
    </div>
  );
}
