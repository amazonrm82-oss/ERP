import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { buttonClasses } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { UsersIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { TextLink } from "@/components/ui/text-link";
import { monthLabel, monthStart, shiftMonth } from "@/features/commissions/model";
import { commissionSettingsPath, commissionStatementPath, commissionsPath } from "@/features/commissions/paths";
import { currentMonth, getCommissionOverview } from "@/features/commissions/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatMoney } from "@/lib/format";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "עמלות" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * CMS-04: the month's commission statements the caller may see (owner (908) א: a rep only their own, a team manager the
 * team's, owners and admins everyone). A rep with only their own statement goes straight to it.
 */
export default async function CommissionsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const [context, inPlan] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "commissions")]);
  if (!inPlan) notFound();
  const today = currentMonth(context.org.timeZone);
  const month = monthStart(firstParam((await searchParams).month)) ?? shiftMonth(today, -1);
  const rows = await getCommissionOverview(orgId, month);
  const others = rows.filter((row) => row.user_id !== context.user.id);
  if (others.length === 0 && rows.length === 1 && !isAdminRole(context.role) && context.role !== "manager") {
    redirect(commissionStatementPath(orgId, context.user.id, month));
  }
  const monthLink = (m: string) => `${commissionsPath(orgId)}?month=${m.slice(0, 7)}`;

  return (
    <>
      <PageHeader
        title="עמלות"
        description={`דפי העמלות של ${monthLabel(month)}.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={monthLink(shiftMonth(month, -1))} className={buttonClasses("secondary", "sm")}>
              לחודש הקודם
            </Link>
            {month < today ? (
              <Link href={monthLink(shiftMonth(month, 1))} className={buttonClasses("secondary", "sm")}>
                לחודש הבא
              </Link>
            ) : null}
            {isAdminRole(context.role) ? (
              <Link href={commissionSettingsPath(orgId)} className={buttonClasses("ghost", "sm")}>
                תוכניות עמלה
              </Link>
            ) : null}
          </div>
        }
      />
      {rows.length === 0 ? (
        <Card>
          <EmptyState
            compact
            icon={<UsersIcon />}
            title="אין דפי עמלות לחודש הזה"
            description={isAdminRole(context.role) ? "שייכו נציגים לתוכנית עמלה בהגדרות העמלות." : "עוד לא שויכת לתוכנית עמלה."}
          />
        </Card>
      ) : (
        <Table caption={`עמלות ${monthLabel(month)}`}>
          <thead>
            <tr>
              <Th>נציג</Th>
              <Th>תוכנית</Th>
              <Th>שורות</Th>
              <Th>סה&quot;כ</Th>
              <Th>מצב</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <Tr key={row.user_id}>
                <Td>
                  <TextLink href={commissionStatementPath(orgId, row.user_id, month)}>{row.name || "משתמש"}</TextLink>
                </Td>
                <Td>{row.plan_name ?? "בלי תוכנית"}</Td>
                <Td>{row.lines}</Td>
                <Td dir="ltr" className="text-end">
                  {row.total_agorot === null ? "אחרי אישור" : formatMoney(row.total_agorot)}
                </Td>
                <Td>{row.status === "approved" ? <Badge tone="success">אושר וננעל</Badge> : <Badge>פתוח</Badge>}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
