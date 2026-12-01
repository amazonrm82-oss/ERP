import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatMoney } from "@/lib/format";
import { paths } from "@/lib/paths";

import { costText, monthLabel, quantityText, rowCostText, UNIT_KEYS, UNIT_LABELS, type OrgCostRow, type OrgCosts } from "../costs";

const LINE_OF = { sms_segment: "sms", whatsapp_message: "whatsapp", ai_credit: "ai", storage_gb_month: "storage" } as const;

// ADM-07: what one business cost against what it paid, this month and the month before (finance and the platform owner).
export function OrgCostsCard({ costs }: { costs: OrgCosts | null }) {
  return (
    <Card aria-labelledby="costs">
      <CardHeader id="costs" title="עלויות מול תשלום" />
      <CardBody className="space-y-4">
        {costs ? (
          costs.months.map((m) => (m.rows[0] ? <MonthBlock key={m.month} month={m.month} row={m.rows[0]} /> : null))
        ) : (
          <p className="text-ink-soft">לא הצלחנו לקרוא את העלויות.</p>
        )}
        <p className="text-sm text-ink-soft">
          מחירי היחידות נקבעים <Link href={paths.adminCosts} className="underline underline-offset-4">בדף העלויות</Link>. האחסון של כל חודש נמדד בתחילת החודש; חודש בלי מדידה מוצג „אין נתונים”.
        </p>
      </CardBody>
    </Card>
  );
}

export function MonthBlock({ month, row }: { month: string; row: OrgCostRow }) {
  return (
    <section aria-label={monthLabel(month.slice(0, 7))}>
      <h3 className="mb-1.5 font-medium">{monthLabel(month.slice(0, 7))}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-md">
        {UNIT_KEYS.map((key) => {
          const line = row[LINE_OF[key]];
          return (
            <div key={key} className="contents">
              <dt className="text-ink-soft">{UNIT_LABELS[key].title}</dt>
              <dd>
                {quantityText(key, line.quantity)} · {costText(line, !row.missingPrices.includes(key))}
              </dd>
            </div>
          );
        })}
        <dt className="text-ink-soft">עלות</dt>
        <dd className="font-medium">
          {rowCostText(row)}
          {row.missingPrices.length > 0 ? <span className="block text-sm font-normal text-ink-soft">חסר מחיר: {row.missingPrices.map((k) => UNIT_LABELS[k].title).join(", ")}</span> : null}
        </dd>
        <dt className="text-ink-soft">שילם (לפני מע&quot;מ)</dt>
        <dd>
          {formatMoney(row.paidNetAgorot)}
          {row.pendingInvoices > 0 ? <span className="block text-sm text-ink-soft">ממתין לחשבונית: {formatMoney(row.pendingNetAgorot)}</span> : null}
        </dd>
        <dt className="text-ink-soft">פער</dt>
        <dd className="font-medium">{row.missingPrices.length > 0 ? "—" : formatMoney(row.marginAgorot)}</dd>
      </dl>
    </section>
  );
}
