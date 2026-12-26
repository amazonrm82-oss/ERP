import type { Metadata } from "next";
import Link from "next/link";

import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { AutoRefresh } from "@/features/forecast-categories/components/auto-refresh";
import {
  FORECAST_CATEGORY_LABELS,
  LEADERBOARD_PERIOD_LABELS,
  LEADERBOARD_PERIODS,
  leaderboardPath,
  leaderboardPeriod,
  leaderboardTotals,
} from "@/features/forecast-categories/categories";
import { getLeaderboard } from "@/features/forecast-categories/queries";
import { cn } from "@/lib/cn";
import { formatDate, formatMoney } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "לוח תוצאות" };

type Props = { params: Promise<{ orgId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

/**
 * GOL-05: the leaderboard of the current period for an office screen: per rep, won deals and their value, and the open deals'
 * value by the forecast category the rep set. Counted under the viewer's own read rights (public.forecast_leaderboard is
 * invoker). ?tv=1 shows it large and reads it again every 5 minutes.
 */
export default async function LeaderboardPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = (await searchParams) ?? {};
  const period = leaderboardPeriod(query.period);
  const tv = query.tv === "1";
  const board = await getLeaderboard(orgId, period);
  const href = (next: { period?: string; tv?: boolean }) => {
    const search = new URLSearchParams();
    search.set("period", next.period ?? period);
    if (next.tv ?? tv) search.set("tv", "1");
    return `${leaderboardPath(orgId)}?${search.toString()}`;
  };

  if (!board.allowed) {
    return (
      <>
        <PageHeader title="לוח תוצאות" back={{ href: paths.reports(orgId), label: "דוחות" }} />
        <Card>
          <EmptyState compact title="לא כלול בחבילה הנוכחית" description="קטגוריות תחזית ולוח תוצאות עוד לא פתוחים בחבילה של העסק." />
        </Card>
      </>
    );
  }
  const totals = leaderboardTotals(board.rows);
  const cell = cn("px-3 py-2 text-start", tv ? "text-xl" : "text-md");
  const head = cn("px-3 py-2 text-start font-medium text-ink-soft", tv ? "text-lg" : "text-sm");

  return (
    <>
      {tv ? <AutoRefresh seconds={300} /> : null}
      <PageHeader
        title="לוח תוצאות"
        description={`${LEADERBOARD_PERIOD_LABELS[period]}: ${formatDate(board.period_start)} עד ${formatDate(board.period_end)}`}
        back={{ href: paths.reports(orgId), label: "דוחות" }}
        actions={
          <ButtonLink href={href({ tv: !tv })} variant="secondary" size="sm">
            {tv ? "תצוגה רגילה" : "מסך משרד"}
          </ButtonLink>
        }
      />
      <nav aria-label="תקופה" className="mb-4 flex flex-wrap gap-2">
        {LEADERBOARD_PERIODS.map((option) => (
          <Link
            key={option}
            href={href({ period: option })}
            aria-current={option === period ? "page" : undefined}
            className={cn("rounded-md border px-3 py-1.5 text-sm", option === period ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-soft")}
          >
            {LEADERBOARD_PERIOD_LABELS[option]}
          </Link>
        ))}
      </nav>
      {board.partial ? (
        <p role="status" className="mb-4 rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
          הלוח מציג רק עסקאות שיש לכם הרשאה לראות.
        </p>
      ) : null}
      <Card aria-labelledby="leaderboard-title">
        <CardHeader id="leaderboard-title" title="נציגים" />
        {board.rows.length === 0 ? (
          <EmptyState compact title="עוד אין תוצאות בתקופה" description="עסקאות שנסגרו בזכייה, ועסקאות פתוחות עם קטגוריית תחזית, יופיעו כאן." />
        ) : (
          <CardBody className="overflow-x-auto p-0">
            <table className="w-full min-w-[36rem] border-collapse">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className={head}>#</th>
                  <th scope="col" className={head}>נציג</th>
                  <th scope="col" className={head}>נסגרו בזכייה</th>
                  <th scope="col" className={head}>סכום שנסגר</th>
                  <th scope="col" className={head}>{FORECAST_CATEGORY_LABELS.commit}</th>
                  <th scope="col" className={head}>{FORECAST_CATEGORY_LABELS.likely}</th>
                  <th scope="col" className={head}>{FORECAST_CATEGORY_LABELS.possible}</th>
                </tr>
              </thead>
              <tbody>
                {board.rows.map((row, index) => (
                  <tr key={row.owner_id ?? "none"} className="border-b border-line">
                    <td className={cn(cell, "font-semibold")}>{index + 1}</td>
                    <th scope="row" className={cn(cell, "font-medium")}>{row.owner_id ? row.name || "משתמש" : "ללא אחראי"}</th>
                    <td className={cell}>{row.won_deals}</td>
                    <td className={cn(cell, "font-semibold")}>{formatMoney(row.won_amount)}</td>
                    <td className={cell}>{formatMoney(row.commit_amount)}</td>
                    <td className={cell}>{formatMoney(row.likely_amount)}</td>
                    <td className={cell}>{formatMoney(row.possible_amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className={cell} />
                  <th scope="row" className={cn(cell, "font-semibold")}>סך הכול</th>
                  <td className={cn(cell, "font-semibold")}>{totals.won_deals}</td>
                  <td className={cn(cell, "font-semibold")}>{formatMoney(totals.won_amount)}</td>
                  <td className={cn(cell, "font-semibold")}>{formatMoney(totals.commit_amount)}</td>
                  <td className={cn(cell, "font-semibold")}>{formatMoney(totals.likely_amount)}</td>
                  <td className={cn(cell, "font-semibold")}>{formatMoney(totals.possible_amount)}</td>
                </tr>
              </tfoot>
            </table>
          </CardBody>
        )}
      </Card>
      <p className="mt-3 text-sm text-ink-soft">בטוח, סביר ואפשרי: סכום העסקאות הפתוחות שהנציג סימן בקטגוריה, שתאריך הסגירה הצפוי שלהן עד סוף התקופה או שלא נקבע.</p>
    </>
  );
}
