import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { getExpensesAccess } from "@/features/expenses/access";
import { monthBounds, monthTitle, parseMonth, shiftMonth } from "@/features/expenses/month";
import { expenseProfitPath, expensesPath } from "@/features/expenses/paths";
import { marginText } from "@/features/expenses/profit";
import { getProfitReport } from "@/features/expenses/profit-server";
import { getOrgContext } from "@/features/shell/queries";
import { formatMoney, zoneDate, zonedIso } from "@/lib/format";

export const metadata: Metadata = { title: "רווחיות עסקאות" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<{ month?: string }> };

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";

// EXP-02 (owner (903) ג): the profitability of the deals won in a month: revenue (lines before VAT, else the deal's
// amount), less the product costs kept on the lines, less the expenses recorded on each deal. Expenses on no deal are
// counted apart. For whoever sees costs, while the plan holds `expenses` and the module is on.
export default async function ExpenseProfitPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const { month: monthParam } = await searchParams;
  const [context, access] = await Promise.all([getOrgContext(orgId), getExpensesAccess(orgId)]);
  if (!access.on) notFound();
  const back = { href: expensesPath(orgId), label: "להוצאות" };
  if (!access.seesCosts) {
    return (
      <>
        <PageHeader title="רווחיות עסקאות" back={back} />
        <LockedState title="אין גישה לרווחיות" description="רווחיות רואים בעלים, מנהלי מערכת, מנהלים ומי שקיבל הרשאה לראות עלויות." />
      </>
    );
  }
  const tz = context.org.timeZone;
  const month = parseMonth(monthParam) ?? zoneDate(new Date(), tz).slice(0, 7);
  const { from, to } = monthBounds(month);
  const report = await getProfitReport(orgId, zonedIso(from, "00:00", tz), zonedIso(to, "00:00", tz));
  if (!report.allowed) notFound();
  const { totals, rows } = report;

  return (
    <>
      <PageHeader title="רווחיות עסקאות" description="העסקאות שנסגרו בהצלחה בחודש, מהפחות רווחית: הכנסה, פחות עלות המוצרים, פחות ההוצאות הישירות." back={back} />
      <div className="space-y-5">
        <nav aria-label="בחירת חודש" className="flex flex-wrap items-center justify-between gap-2">
          <Link href={`${expenseProfitPath(orgId)}?month=${shiftMonth(month, -1)}`} className={linkClass}>
            החודש הקודם
          </Link>
          <h2 className="text-lg font-semibold">{monthTitle(month)}</h2>
          <Link href={`${expenseProfitPath(orgId)}?month=${shiftMonth(month, 1)}`} className={linkClass}>
            החודש הבא
          </Link>
        </nav>
        <Card aria-labelledby="profit-totals">
          <CardHeader id="profit-totals" title="סיכום" />
          <CardBody className="space-y-3">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <dt className="text-sm text-ink-soft">הכנסה</dt>
                <dd className="font-semibold">{formatMoney(totals.revenue)}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-soft">עלות מוצרים</dt>
                <dd className="font-semibold">{formatMoney(totals.product_cost)}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-soft">הוצאות ישירות</dt>
                <dd className="font-semibold">{formatMoney(totals.expenses)}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-soft">רווח</dt>
                <dd className={totals.profit < 0 ? "font-semibold text-danger" : "font-semibold"}>{formatMoney(totals.profit)}</dd>
              </div>
            </dl>
            <p className="text-sm text-ink-soft">
              {`${totals.deals} עסקאות.`}
              {totals.uncosted_lines > 0 ? ` ${totals.uncosted_lines} שורות בלי עלות נספרות בלי עלות.` : ""}
              {totals.deals_by_amount > 0 ? ` ב-${totals.deals_by_amount} עסקאות בלי שורות, ההכנסה היא הסכום של העסקה.` : ""}
              {totals.more ? " החודש מכיל יותר מ-500 עסקאות; הסיכום הוא של 500 האחרונות." : ""}
            </p>
            <p className="text-sm text-ink-soft">
              {`הוצאות החודש שלא שויכו לעסקה: ${formatMoney(totals.expenses_without_deal)} (${totals.expenses_without_deal_count}). הן לא נכללות ברווח של אף עסקה.`}
            </p>
          </CardBody>
        </Card>
        {rows.length === 0 ? (
          <EmptyState title="אין עסקאות שנסגרו בחודש הזה" description="כשעסקה נסגרת בהצלחה, הרווחיות שלה מופיעה כאן." />
        ) : (
          <Card aria-labelledby="profit-rows">
            <CardHeader id="profit-rows" title="לפי עסקה" />
            <ul className="divide-y divide-line">
              {rows.map((row) => (
                <li key={row.deal_id} className="space-y-1 px-4 py-3 sm:px-5">
                  <p className="flex flex-wrap items-baseline justify-between gap-2">
                    <Link href={`/o/${orgId}/deals/${row.deal_id}`} className={linkClass}>
                      {row.name}
                    </Link>
                    <span className={row.profit < 0 ? "font-semibold text-danger" : "font-semibold"}>
                      {formatMoney(row.profit)} <span className="text-sm text-ink-soft">({marginText(row.margin_bp)})</span>
                    </span>
                  </p>
                  <p className="text-sm text-ink-soft">
                    {`הכנסה ${formatMoney(row.revenue)} · עלות מוצרים ${formatMoney(row.product_cost)} · הוצאות ${formatMoney(row.expenses)}`}
                    {row.expense_count > 0 ? ` (${row.expense_count})` : ""}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
