import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { orgHasFeature } from "@/features/settings/queries";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/format";
import { paths } from "@/lib/paths";

import { agingRows } from "../debt";
import { GROUP_PARTIAL_TEXT, groupNet, groupSizeText, groupTree } from "../group";
import { getGroupBalance, ledgerInPlan } from "../queries";

type Props = { orgId: string; companyId: string; childCount: number };

// indent by depth with logical padding (RTL safe); deeper levels share the last step
const INDENT = ["ps-3", "ps-6", "ps-9", "ps-12"] as const;
const indent = (depth: number) => INDENT[Math.min(depth, INDENT.length - 1)];

/**
 * BAL-05: the combined balance of a company with its branches and subsidiaries (every company under it, CON-07). Open
 * debt, overdue debt and credit over the whole group, each document or payment counted once, and the same figures per
 * company. Shown only when the company has companies under it, with the ledger's keys and `group_balance`, to the people
 * who open the ledger (BAL-01). When some company or money row of the group is hidden from the user, only the names show.
 */
export async function GroupBalanceCard({ orgId, companyId, childCount }: Props) {
  if (childCount === 0) return null;
  const [inPlan, keyed] = await Promise.all([ledgerInPlan(orgId), orgHasFeature(orgId, "group_balance")]);
  if (!inPlan || !keyed) return null;
  const group = await getGroupBalance(orgId, companyId);
  if (!group || !group.allowed) return null;
  const titleId = `group-balance-${companyId}`;

  if (!("today" in group)) {
    return (
      <Card aria-labelledby={titleId}>
        <CardHeader id={titleId} title="יתרה מאוחדת לקבוצה" />
        <CardBody className="space-y-3">
          {group.partial ? (
            <>
              <p className="rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink" role="note">
                {GROUP_PARTIAL_TEXT}
              </p>
              <ul className="text-sm">
                {groupTree(group.companies).map((row) => (
                  <li key={row.id} className={cn("py-1", indent(row.depth))}>
                    <Link href={paths.company(orgId, row.id)} className="underline-offset-4 hover:underline">
                      <bdi>{row.name}</bdi>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-sm text-ink-soft" role="note">
              {group.companies_count === undefined
                ? "בקבוצה יותר חברות ממה שאפשר לסכם כאן (עד 200)."
                : `בקבוצה ${group.companies_count} חברות, יותר ממה שאפשר לסכם כאן (עד 200).`}
            </p>
          )}
        </CardBody>
      </Card>
    );
  }

  const net = groupNet(group);
  const aging = group.open_debt > 0 ? agingRows(group.aging) : null;
  return (
    <Card aria-labelledby={titleId}>
      <CardHeader id={titleId} title="יתרה מאוחדת לקבוצה" />
      <CardBody className="space-y-4">
        <p className="text-sm text-ink-soft">{groupSizeText(group.companies_count)}. כל מסמך ותשלום נספרים פעם אחת.</p>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-ink-soft">יתרת חוב פתוחה</dt>
            <dd className="text-md font-semibold tabular-nums">{formatMoney(group.open_debt)}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">חוב באיחור</dt>
            <dd className={cn("text-md font-semibold tabular-nums", group.overdue_debt > 0 && "text-danger")}>{formatMoney(group.overdue_debt)}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">יתרת זכות</dt>
            <dd className="text-md font-semibold tabular-nums">{formatMoney(group.credit)}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">{net >= 0 ? "נטו לתשלום" : "נטו לזכות הקבוצה"}</dt>
            <dd className="text-md font-semibold tabular-nums">{formatMoney(Math.abs(net))}</dd>
          </div>
        </dl>

        <div className="overflow-x-auto rounded-lg border border-line" role="region" aria-label="יתרה לפי חברה" tabIndex={0}>
          <table className="w-full min-w-max border-collapse text-sm">
            <caption className="px-3 pt-2 text-start font-medium">לפי חברה</caption>
            <thead>
              <tr className="border-b border-line text-ink-soft">
                <th scope="col" className="px-3 py-2 text-start font-medium">חברה</th>
                <th scope="col" className="px-3 py-2 text-end font-medium">חוב פתוח</th>
                <th scope="col" className="px-3 py-2 text-end font-medium">באיחור</th>
                <th scope="col" className="px-3 py-2 text-end font-medium">זכות</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {groupTree(group.companies).map((row) => (
                <tr key={row.id}>
                  <th scope="row" className={cn("py-2 pe-3 text-start font-normal", indent(row.depth))}>
                    {row.id === companyId ? (
                      <bdi className="font-medium">{row.name}</bdi>
                    ) : (
                      <Link href={paths.company(orgId, row.id)} className="underline-offset-4 hover:underline">
                        <bdi>{row.name}</bdi>
                      </Link>
                    )}
                  </th>
                  <td className="px-3 py-2 text-end tabular-nums">{formatMoney(row.open_debt)}</td>
                  <td className={cn("px-3 py-2 text-end tabular-nums", row.overdue_debt > 0 && "text-danger")}>{formatMoney(row.overdue_debt)}</td>
                  <td className="px-3 py-2 text-end tabular-nums">{formatMoney(row.credit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {aging ? (
          <div className="overflow-x-auto rounded-lg border border-line" role="region" aria-label="גיול החוב של הקבוצה" tabIndex={0}>
            <table className="w-full border-collapse text-sm">
              <caption className="px-3 pt-2 text-start font-medium">גיול החוב הפתוח של הקבוצה</caption>
              <thead>
                <tr className="border-b border-line text-ink-soft">
                  <th scope="col" className="px-3 py-2 text-start font-medium">ותק</th>
                  <th scope="col" className="px-3 py-2 text-end font-medium">סכום</th>
                  <th scope="col" className="px-3 py-2 text-end font-medium">חלק מהחוב</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {aging.map((row) => (
                  <tr key={row.key} className={cn(row.amount === 0 && "text-ink-soft")}>
                    <th scope="row" className="px-3 py-2 text-start font-normal">{row.label}</th>
                    <td className="px-3 py-2 text-end tabular-nums">{formatMoney(row.amount)}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{row.percent === null ? "" : `${row.percent}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="text-sm text-ink-soft">תמונת ניהול, לא הנהלת חשבונות. חברה שבסל המחזור לא נכללת, אבל החברות שתחתיה נכללות.</p>
      </CardBody>
    </Card>
  );
}
