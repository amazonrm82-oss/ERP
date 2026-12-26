import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { approveCommissionStatementAction } from "@/features/commissions/actions";
import { BASIS_LABELS, KIND_LABELS, bpText, lineTitle, monthLabel, monthStart, shiftMonth } from "@/features/commissions/model";
import { commissionExportPath, commissionStatementPath, commissionsPath } from "@/features/commissions/paths";
import { currentMonth, getCommissionStatement } from "@/features/commissions/queries";
import { canExport } from "@/features/reports/request";
import { getMyPermissions } from "@/features/permissions/queries";
import { buttonClasses } from "@/components/ui/button";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { DbReadError } from "@/lib/db-read";
import { formatDate, formatMoney, zonedIso } from "@/lib/format";
import { isUuid } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "דף עמלות" };

type Props = {
  params: Promise<{ orgId: string; userId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const day = (date: string | null | undefined) => (date ? formatDate(zonedIso(date, "12:00:00")) : "");

/**
 * CMS-04 / CMS-05: one person's monthly statement: the lines (deals, documents or payments), the basis, the rate and the
 * amount, the offsets of earlier approved months, approval and lock, and export. Without cost rights a profit plan shows
 * amounts only (the database leaves the profit and the rate out).
 */
export default async function CommissionStatementPage({ params, searchParams }: Props) {
  const { orgId, userId } = await params;
  if (!isUuid(userId)) notFound();
  const [context, inPlan] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "commissions")]);
  if (!inPlan) notFound();
  const month = monthStart(firstParam((await searchParams).month)) ?? shiftMonth(currentMonth(context.org.timeZone), -1);
  let statement;
  try {
    statement = await getCommissionStatement(orgId, userId, month);
  } catch (error) {
    // owner (908) א: someone else's statement does not exist for a caller who may not see it
    if (error instanceof DbReadError && error.code === "42501") notFound();
    throw error;
  }
  const [members, granted] = await Promise.all([listMembers(orgId), getMyPermissions(orgId)]);
  const person = members.find((m) => m.userId === userId)?.name ?? "עובד שעזב";
  const exportable = userId === context.user.id || canExport(context.role, granted);
  const plan = statement.plan;
  const showBasis = statement.items.some((i) => i.basis_agorot !== undefined && i.basis_agorot !== null);
  const uncosted = statement.items.reduce((n, i) => n + (i.uncosted_lines ?? 0), 0);

  return (
    <>
      <PageHeader
        title={`עמלות ${person}`}
        description={`${monthLabel(month)}${plan ? ` · ${plan.name}: ${BASIS_LABELS[plan.basis]}, ${KIND_LABELS[plan.kind]}${plan.rate_bp !== undefined && plan.rate_bp !== null ? ` ${bpText(plan.rate_bp)}` : ""}` : ""}`}
        back={{ href: `${commissionsPath(orgId)}?month=${month.slice(0, 7)}`, label: "כל דפי העמלות" }}
        actions={
          exportable ? (
            <div className="flex flex-wrap gap-2">
              <a href={commissionExportPath(orgId, userId, month, "xlsx")} className={buttonClasses("secondary", "sm")} download>
                ייצוא ל-Excel
              </a>
              <a href={commissionExportPath(orgId, userId, month, "csv")} className={buttonClasses("secondary", "sm")} download>
                ייצוא ל-CSV
              </a>
            </div>
          ) : null
        }
      />
      <Card className="mb-4">
        <CardBody className="flex flex-wrap items-center gap-3 text-md">
          {statement.status === "approved" ? (
            <Badge tone="success">אושר וננעל{statement.approved_at ? ` ב-${formatDate(statement.approved_at)}` : ""}</Badge>
          ) : (
            <Badge>פתוח: מחושב מחדש בכל פתיחה עד האישור</Badge>
          )}
          {statement.costs_pending ? (
            <span className="text-ink-soft">
              {statement.costs_partial
                ? "הסכומים מחושבים לפי הרווח, וחלק מהעסקאות בחודש לא פתוחות לכם. הם יוצגו אחרי שמי שרואה את כל העסקאות והעלויות יאשר את החודש."
                : "הסכומים מחושבים לפי הרווח ויוצגו אחרי שמי שמורשה לראות עלויות יאשר את החודש."}
            </span>
          ) : (
            <>
              <span className="text-ink-soft">
                שורות: <span dir="ltr">{formatMoney(statement.items_agorot)}</span>
              </span>
              {statement.adjustments.length > 0 ? (
                <span className="text-ink-soft">
                  קיזוזים: <span dir="ltr">{formatMoney(statement.adjustments_agorot)}</span>
                </span>
              ) : null}
              <span className="font-semibold text-ink">
                סה&quot;כ: <span dir="ltr">{formatMoney(statement.total_agorot)}</span>
              </span>
            </>
          )}
          {statement.status === "open" && statement.may_approve && statement.month_ended && (plan || statement.adjustments.length > 0) && !statement.costs_pending ? (
            <ActionButton
              action={approveCommissionStatementAction.bind(null, orgId, userId, month)}
              pendingText="מאשרים…"
              variant="primary"
              confirm="לאשר ולנעול את הדף? אחרי האישור הסכומים לא משתנים, ושינוי מאוחר יותר יופיע כקיזוז בחודש הבא שעוד לא אושר."
              confirmLabel="אישור ונעילה"
            >
              אישור ונעילה
            </ActionButton>
          ) : null}
          {statement.status === "open" && statement.may_approve && !statement.month_ended ? (
            <span className="text-sm text-ink-soft">אפשר לאשר אחרי שהחודש נגמר.</span>
          ) : null}
        </CardBody>
      </Card>
      {!plan && statement.status === "open" ? (
        <Card className="mb-4">
          <CardBody>
            <p className="text-md text-ink-soft">
              {statement.adjustments.length > 0
                ? "אין תוכנית עמלה פעילה, ולכן אין שורות לחודש הזה. הקיזוזים מחודשים שאושרו עדיין צריכים אישור."
                : "אין תוכנית עמלה פעילה, ולכן אין שורות לחודש הזה."}
            </p>
          </CardBody>
        </Card>
      ) : null}
      {uncosted > 0 ? <p className="mb-3 text-sm text-ink-soft">{uncosted === 1 ? "שורת עסקה אחת בלי עלות לא נספרה ברווח." : `${uncosted} שורות עסקה בלי עלות לא נספרו ברווח.`}</p> : null}
      {statement.items.length > 0 ? (
        <Table caption="שורות החודש" className="mb-4">
          <thead>
            <tr>
              <Th>שורה</Th>
              <Th>תאריך</Th>
              <Th>הכנסה</Th>
              {showBasis ? <Th>בסיס</Th> : null}
              {showBasis || plan?.kind !== "percent_profit" ? <Th>אחוז</Th> : null}
              <Th>חלק</Th>
              <Th>עמלה</Th>
            </tr>
          </thead>
          <tbody>
            {statement.items.map((item) => (
              <Tr key={item.key}>
                <Td className="break-words">{lineTitle(item)}</Td>
                <Td className="whitespace-nowrap">{day(item.date)}</Td>
                <Td dir="ltr" className="text-end">
                  {formatMoney(item.revenue_agorot ?? null)}
                </Td>
                {showBasis ? (
                  <Td dir="ltr" className="text-end">
                    {formatMoney(item.basis_agorot ?? null)}
                  </Td>
                ) : null}
                {showBasis || plan?.kind !== "percent_profit" ? <Td dir="ltr">{bpText(item.rate_bp)}</Td> : null}
                <Td dir="ltr">{bpText(item.share_bp)}</Td>
                <Td dir="ltr" className="text-end font-medium">
                  {item.amount_agorot === undefined ? "" : formatMoney(item.amount_agorot)}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {statement.adjustments.length > 0 ? (
        <Table caption="קיזוזים מחודשים שכבר אושרו">
          <thead>
            <tr>
              <Th>שורה</Th>
              <Th>חודש מקורי</Th>
              <Th>מה השתנה</Th>
              <Th>סכום</Th>
            </tr>
          </thead>
          <tbody>
            {statement.adjustments.map((adjustment) => (
              <Tr key={`${adjustment.month}-${adjustment.key}`}>
                <Td className="break-words">{lineTitle(adjustment)}</Td>
                <Td>
                  <a className="text-accent-strong underline" href={commissionStatementPath(orgId, userId, adjustment.month)}>
                    {monthLabel(adjustment.month)}
                  </a>
                </Td>
                <Td>{adjustment.reason === "removed" ? "בוטל אחרי האישור" : "השתנה אחרי האישור"}</Td>
                <Td dir="ltr" className="text-end font-medium">
                  {formatMoney(adjustment.amount_agorot)}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      ) : null}
    </>
  );
}
