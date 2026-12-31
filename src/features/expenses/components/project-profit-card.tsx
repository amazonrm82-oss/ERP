import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatMoney } from "@/lib/format";

import { getExpensesAccess } from "../access";
import { marginText, projectProfitNote } from "../profit";
import { getProjectProfit } from "../profit-server";

/**
 * EXP-02: the project's profitability: its deal's revenue, less the product costs, less the project's direct expenses.
 * Shown while the plan holds `expenses`, the module is on and the person sees costs; nothing otherwise.
 */
export async function ProjectProfitCard({ orgId, projectId }: { orgId: string; projectId: string }) {
  const access = await getExpensesAccess(orgId);
  if (!access.on || !access.seesCosts) return null;
  // an optional card: a failed read shows one line and never breaks the project page
  let profit: Awaited<ReturnType<typeof getProjectProfit>>;
  try {
    profit = await getProjectProfit(orgId, projectId);
  } catch {
    return (
      <Card aria-labelledby="project-profit">
        <CardHeader id="project-profit" title="רווחיות הפרויקט" />
        <CardBody>
          <p className="text-sm text-ink-soft">לא הצלחנו לחשב את הרווחיות כרגע. רעננו את הדף בעוד רגע.</p>
        </CardBody>
      </Card>
    );
  }
  if (!profit.allowed) return null;
  const money = (value: number | null) => (value === null ? "—" : formatMoney(value));
  return (
    <Card aria-labelledby="project-profit">
      <CardHeader id="project-profit" title="רווחיות הפרויקט" />
      <CardBody className="space-y-3">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <dt className="text-sm text-ink-soft">הכנסה</dt>
            <dd className="font-semibold">{money(profit.revenue)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-soft">עלות מוצרים</dt>
            <dd className="font-semibold">{money(profit.product_cost)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-soft">הוצאות ישירות</dt>
            <dd className="font-semibold">{formatMoney(profit.expenses)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-soft">רווח</dt>
            <dd className={profit.profit !== null && profit.profit < 0 ? "font-semibold text-danger" : "font-semibold"}>
              {money(profit.profit)}
              {profit.profit !== null ? <span className="text-sm text-ink-soft"> ({marginText(profit.margin_bp)})</span> : null}
            </dd>
          </div>
        </dl>
        <p className="text-sm text-ink-soft">{projectProfitNote(profit)}</p>
      </CardBody>
    </Card>
  );
}
