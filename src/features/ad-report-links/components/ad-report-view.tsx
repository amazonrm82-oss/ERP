import { Table, Td, Th, Tr } from "@/components/ui/table";
import { formatDate, formatMoney, formatNumber, zonedIso } from "@/lib/format";

import type { AdReportRow, PublicAdReport } from "../public";

const day = (date: string) => formatDate(zonedIso(date, "12:00:00"));
const rate = (value: number | null) => (value === null ? "—" : `${formatNumber(value)}%`);

/** "1 בנובמבר 2026 עד 30 בנובמבר 2026" */
export const adReportPeriodText = (report: Pick<PublicAdReport, "periodFrom" | "periodTo">) => `${day(report.periodFrom)} עד ${day(report.periodTo)}`;

const money = (value: number | null) => (value === null ? "—" : formatMoney(value));

type RowsProps = { caption: string; first: string; rows: AdReportRow[]; empty: string; costs?: boolean; relevantCost?: boolean };

/**
 * One table of the snapshot. Labels are plain text only (owner (797) א): React escapes them, and they never become a link.
 * The cost columns only when the snapshot holds costs (owner (798) ב), and only on the tables whose rows carry them (the
 * campaigns and, owner (804) ב, the platforms; never the ads). The cost per relevant lead (805) ב only when it was kept.
 */
function Rows({ caption, first, rows, empty, costs = false, relevantCost = false }: RowsProps) {
  if (rows.length === 0) {
    return (
      <section className="space-y-2">
        <h2 className="text-base font-semibold">{caption}</h2>
        <p className="text-sm text-ink-soft">{empty}</p>
      </section>
    );
  }
  return (
    <Table caption={caption}>
      <thead>
        <tr>
          <Th>{first}</Th>
          <Th>לידים</Th>
          <Th>רלוונטיים</Th>
          <Th>אחוז רלוונטיים</Th>
          <Th>נסגרו</Th>
          <Th>הכנסה</Th>
          {costs ? (
            <>
              <Th>עלות</Th>
              <Th>עלות לליד</Th>
              {relevantCost ? <Th>עלות לליד רלוונטי</Th> : null}
              <Th>עלות לעסקה שנסגרה</Th>
              <Th>החזר על ההשקעה</Th>
            </>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Tr key={r.key}>
            <Td className="max-w-64 break-words">
              <bdi>{r.label}</bdi>
            </Td>
            <Td>{formatNumber(r.leads)}</Td>
            <Td>{formatNumber(r.relevant)}</Td>
            <Td>{rate(r.relevantRate)}</Td>
            <Td>{formatNumber(r.deals)}</Td>
            <Td className="whitespace-nowrap">{formatMoney(r.revenue)}</Td>
            {costs ? (
              <>
                <Td className="whitespace-nowrap">{money(r.costs?.cost ?? null)}</Td>
                <Td className="whitespace-nowrap">{money(r.costs?.costPerLead ?? null)}</Td>
                {relevantCost ? <Td className="whitespace-nowrap">{money(r.costs?.costPerRelevant ?? null)}</Td> : null}
                <Td className="whitespace-nowrap">{money(r.costs?.costPerDeal ?? null)}</Td>
                <Td>{rate(r.costs?.roiPercent ?? null)}</Td>
              </>
            ) : null}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

/**
 * ADS-06: the shared lead quality report as stored when it was made: the totals, then per campaign, per campaign and ad, and
 * per platform. Numbers and marketing labels only.
 */
export function AdReportView({ report, showExpiry = true }: { report: PublicAdReport; showExpiry?: boolean }) {
  const kpis = [
    { label: "לידים", value: formatNumber(report.totals.leads) },
    { label: "רלוונטיים", value: `${formatNumber(report.totals.relevant)} (${rate(report.totals.relevantRate)})` },
    { label: "נסגרו", value: formatNumber(report.totals.deals) },
    { label: "הכנסה מעסקאות שנסגרו", value: formatMoney(report.totals.revenue) },
    ...(report.costsShown && report.totals.costs
      ? [
          { label: "עלות", value: money(report.totals.costs.cost) },
          { label: "עלות לליד", value: money(report.totals.costs.costPerLead) },
          ...(report.relevantCostShown ? [{ label: "עלות לליד רלוונטי", value: money(report.totals.costs.costPerRelevant ?? null) }] : []),
          { label: "עלות לעסקה שנסגרה", value: money(report.totals.costs.costPerDeal) },
          { label: "החזר על ההשקעה", value: rate(report.totals.costs.roiPercent) },
        ]
      : []),
  ];
  return (
    <div className="space-y-6">
      <p className="text-sm text-ink-soft">
        תמונה שמורה מ-{day(report.takenOn)}, לקריאה בלבד. המספרים לא מתעדכנים.
        {showExpiry ? ` הקישור בתוקף עד ${day(report.expiresOn)}.` : null}
      </p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-lg border border-line bg-surface px-4 py-3">
            <dt className="text-sm text-ink-soft">{k.label}</dt>
            <dd className="mt-1 text-lg font-semibold break-words">{k.value}</dd>
          </div>
        ))}
      </dl>
      <Rows
        caption="לפי קמפיין"
        first="קמפיין"
        rows={report.campaigns}
        empty="אין לידים בתקופה הזו."
        costs={report.costsShown}
        relevantCost={report.relevantCostShown}
      />
      <Rows caption="לפי קמפיין ומודעה" first="קמפיין · מודעה" rows={report.ads} empty="אין לידים בתקופה הזו." />
      <Rows
        caption="לפי פלטפורמה"
        first="פלטפורמה"
        rows={report.platforms}
        empty="אין לידים בתקופה הזו."
        costs={report.platformCostsShown}
        relevantCost={report.relevantCostShown}
      />
      <p className="text-sm text-ink-soft">
        ליד רלוונטי: לפי הגדרת העסק. נסגרו: לידים שהפכו לעסקה שנסגרה בהצלחה. ההכנסה היא סכום העסקאות האלה.
        {report.costsShown
          ? " העלות היא הוצאות הפרסום שנמשכו מחשבונות המודעות לימי התקופה, לפני מע\"מ. החזר על ההשקעה = (הכנסה פחות עלות) חלקי עלות."
          : null}
        {report.platformCostsShown ? " עלות לפי פלטפורמה היא ההוצאה שנמשכה מחשבונות Meta ו-Google; ל\"אחר\" אין חשבון מודעות ולכן אין עלות." : null}
      </p>
    </div>
  );
}
