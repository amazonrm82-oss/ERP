import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { NPS_GROUP_LABELS, NPS_MIN_RESPONSES } from "@/features/nps/nps";
import { getNpsDueContacts, getNpsReport } from "@/features/nps/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "דוח סקר המלצה" };

type Props = { params: Promise<{ orgId: string }> };

function yearBefore(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const back = new Date(Date.UTC(y - 1, m - 1, d));
  return back.toISOString().slice(0, 10);
}

// RET-03: the last 12 months' NPS by month, and the customers due for a survey (RLS decides what is counted).
export default async function NpsReportPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  if (!(await orgHasFeature(orgId, "nps_surveys"))) {
    return (
      <>
        <PageHeader title="דוח סקר המלצה (NPS)" back={{ href: paths.reports(orgId), label: "דוחות" }} />
        <Card>
          <EmptyState kind="locked" title="סקר המלצה אינו כלול בחבילה הנוכחית." />
        </Card>
      </>
    );
  }
  const to = zoneDate(new Date(), context.org.timeZone);
  const from = yearBefore(to);
  const [report, due] = await Promise.all([getNpsReport(orgId, from, to), getNpsDueContacts(orgId)]);
  const npsText = (value: number | null) => (value === null ? `פחות מ-${NPS_MIN_RESPONSES} תשובות` : String(value));
  return (
    <div className="space-y-5">
      <PageHeader title="דוח סקר המלצה (NPS)" back={{ href: paths.reports(orgId), label: "דוחות" }} />
      <Card aria-labelledby="nps-totals-title">
        <CardHeader id="nps-totals-title" title={`12 החודשים האחרונים (${formatDate(from)} עד ${formatDate(to)})`} />
        <CardBody className="space-y-3">
          {report.partial ? <p className="text-sm text-ink-soft">לפי הלקוחות שאתם רואים.</p> : null}
          <dl className="grid gap-x-3 gap-y-1 text-md sm:grid-cols-[auto_1fr]">
            <dt className="font-medium">NPS</dt>
            <dd>{npsText(report.nps)}</dd>
            <dt className="font-medium">תשובות</dt>
            <dd>{report.total}</dd>
            <dt className="font-medium">{NPS_GROUP_LABELS.promoter}</dt>
            <dd>{report.promoters}</dd>
            <dt className="font-medium">{NPS_GROUP_LABELS.passive}</dt>
            <dd>{report.passives}</dd>
            <dt className="font-medium">{NPS_GROUP_LABELS.detractor}</dt>
            <dd>{report.detractors}</dd>
            <dt className="font-medium">ציון ממוצע</dt>
            <dd>{report.average ?? "אין"}</dd>
          </dl>
        </CardBody>
      </Card>
      {report.byMonth.length > 0 ? (
        <Card aria-labelledby="nps-months-title">
          <CardHeader id="nps-months-title" title="לפי חודש" />
          <CardBody className="overflow-x-auto">
            <table className="w-full text-md">
              <thead>
                <tr className="text-start text-sm text-ink-soft">
                  <th scope="col" className="py-1 text-start font-medium">חודש</th>
                  <th scope="col" className="py-1 text-start font-medium">תשובות</th>
                  <th scope="col" className="py-1 text-start font-medium">NPS</th>
                </tr>
              </thead>
              <tbody>
                {report.byMonth.map((m) => (
                  <tr key={m.month} className="border-t border-line">
                    <td className="py-1" dir="ltr">{m.month}</td>
                    <td className="py-1">{m.total}</td>
                    <td className="py-1">{npsText(m.nps)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardBody>
        </Card>
      ) : null}
      <Card aria-labelledby="nps-due-title">
        <CardHeader id="nps-due-title" title="לקוחות שהגיע זמנם לסקר" />
        <CardBody>
          {due.length === 0 ? (
            <p className="text-md text-ink-soft">אין כרגע לקוחות שמחכים לסקר.</p>
          ) : (
            <ul className="space-y-1 text-md">
              {due.map((c) => (
                <li key={c.contactId}>
                  <Link href={paths.contact(orgId, c.contactId)} className="text-accent-strong underline underline-offset-4">
                    {c.name}
                  </Link>
                  <span className="text-ink-soft">
                    {c.lastRespondedOn ? ` · ציון אחרון ${c.lastScore} ב-${formatDate(c.lastRespondedOn)}` : " · עוד לא נשאל"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
