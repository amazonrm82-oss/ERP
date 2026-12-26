import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDate, formatMoney } from "@/lib/format";

import { getExpensesAccess } from "../access";
import { expensesPath } from "../paths";
import { marginText } from "../profit";
import { getDealProfit } from "../profit-server";
import { listDealExpenses } from "../queries";

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";

/**
 * EXP-02: the deal's profitability: revenue (its lines before VAT, else its amount), less the product costs, less the
 * expenses recorded on it. Shown while the plan holds `expenses`, the module is on and the person sees costs; nothing
 * otherwise.
 */
export async function DealProfitCard({ orgId, dealId }: { orgId: string; dealId: string }) {
  const access = await getExpensesAccess(orgId);
  if (!access.on || !access.seesCosts) return null;
  // an optional card: a failed or timed-out read shows one line and never breaks the deal page
  let loaded: [Awaited<ReturnType<typeof getDealProfit>>, Awaited<ReturnType<typeof listDealExpenses>>];
  try {
    loaded = await Promise.all([getDealProfit(orgId, dealId), listDealExpenses(orgId, dealId)]);
  } catch {
    return (
      <Card aria-labelledby="deal-profit">
        <CardHeader id="deal-profit" title="רווחיות העסקה" />
        <CardBody>
          <p className="text-sm text-ink-soft">לא הצלחנו לחשב את הרווחיות כרגע. רעננו את הדף בעוד רגע.</p>
        </CardBody>
      </Card>
    );
  }
  const [profit, expenses] = loaded;
  if (!profit.allowed || profit.deal_id === null) return null;
  const uncosted = profit.lines - profit.costed_lines;
  return (
    <Card aria-labelledby="deal-profit">
      <CardHeader id="deal-profit" title="רווחיות העסקה" />
      <CardBody className="space-y-3">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <dt className="text-sm text-ink-soft">הכנסה</dt>
            <dd className="font-semibold">{formatMoney(profit.revenue)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-soft">עלות מוצרים</dt>
            <dd className="font-semibold">{formatMoney(profit.product_cost)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-soft">הוצאות ישירות</dt>
            <dd className="font-semibold">{formatMoney(profit.expenses)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-soft">רווח</dt>
            <dd className={profit.profit < 0 ? "font-semibold text-danger" : "font-semibold"}>
              {formatMoney(profit.profit)} <span className="text-sm text-ink-soft">({marginText(profit.margin_bp)})</span>
            </dd>
          </div>
        </dl>
        <p className="text-sm text-ink-soft">
          {profit.revenue_source === "amount"
            ? "לעסקה אין שורות מוצר, ולכן ההכנסה היא הסכום של העסקה."
            : profit.revenue_source === "none"
              ? "לעסקה אין שורות מוצר וגם לא סכום."
              : 'ההכנסה היא סכום השורות לפני מע"מ.'}
          {uncosted > 0 ? ` ${uncosted === 1 ? "לשורה אחת" : `ל-${uncosted} שורות`} אין עלות, והן נספרות בלי עלות.` : ""}
          {' הוצאות נספרות לפני מע"מ כשהעסק גובה מע"מ.'}
        </p>
        {expenses.length > 0 ? (
          <ul className="divide-y divide-line">
            {expenses.map((expense) => (
              <li key={expense.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 break-words">
                  {expense.supplierLabel ?? expense.categoryName ?? "הוצאה"} · {formatDate(`${expense.spentOn}T12:00:00Z`)}
                </span>
                <span className="font-medium">{formatMoney(expense.amountAgorot)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-soft">לא נרשמו הוצאות על העסקה.</p>
        )}
        <p className="text-sm">
          <Link href={expensesPath(orgId)} className={linkClass}>
            לכל ההוצאות
          </Link>
        </p>
      </CardBody>
    </Card>
  );
}
