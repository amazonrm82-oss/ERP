import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { BLOCKLIST_CHANNEL_LABELS, BLOCKLIST_REASON_LABELS, isBlocklistChannel, isBlocklistReason } from "@/features/consent-blocklist/model";
import { consentReportPath } from "@/features/consent-report/paths";
import { CONSENT_REPORT_PERIODS, isReportPeriod, rateText, reportRange } from "@/features/consent-report/model";
import { getConsentReport } from "@/features/consent-report/queries";
import { CHANNEL_LABELS, isConsentChannel, isConsentSource, isConsentState, SOURCE_LABELS, STATE_LABELS } from "@/features/consents/model";
import { PrintButton } from "@/features/print/components/print-button";
import { PrintHeader } from "@/features/print/components/print-header";
import { privacyCenterPath } from "@/features/privacy-center/paths";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { formatNumber, zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "דוח הסכמות והסרות" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<{ days?: string }> };

const channelLabel = (code: string) => (isConsentChannel(code) ? CHANNEL_LABELS[code] : isBlocklistChannel(code) ? BLOCKLIST_CHANNEL_LABELS[code] : code);

// CNS-11: the consents and unsubscribes report of the business, made when an owner or admin opens it, with their own
// session (public.report_consents is security invoker). Privacy: every plan. Printable (GAP-11).
export default async function ConsentReportPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const context = await getOrgContext(orgId);
  if (!isAdminRole(context.role)) {
    return (
      <Card>
        <EmptyState kind="locked" title="פנו לבעלים של העסק" description="רק בעלים ומנהלי מערכת רואים את דוח ההסכמות וההסרות." />
      </Card>
    );
  }
  const asked = Number(query.days);
  const days = isReportPeriod(asked) ? asked : 30;
  const { from, to } = reportRange(zoneDate(new Date(), context.org.timeZone), days);
  const report = await getConsentReport(orgId, from, to);
  if (!report) {
    return (
      <Card>
        <EmptyState kind="locked" title="פנו לבעלים של העסק" description="רק בעלים ומנהלי מערכת רואים את דוח ההסכמות וההסרות." />
      </Card>
    );
  }
  const { totals } = report;

  return (
    <div className="space-y-5">
      <PrintHeader orgName={context.org.name} timeZone={context.org.timeZone} />
      <PageHeader title="דוח הסכמות והסרות" back={{ href: privacyCenterPath(orgId), label: "מרכז פרטיות" }} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink-soft">
          כמה הסכמות לקבלת דיוור נרשמו, כמה לקוחות ביקשו להסיר את עצמם ושיעור ההסרה מתוך ההודעות שיצאו בתקופה. בקשת הסרה של לקוח
          היא בקשה בקישור, תשובת &quot;הסר&quot; ב-SMS או תשובה ב-WhatsApp.
        </p>
        <PrintButton label="הדפסת הדוח" />
      </div>
      <Tabs
        label="תקופה"
        className="print:hidden"
        items={CONSENT_REPORT_PERIODS.map((d) => ({ href: consentReportPath(orgId, d), label: d === 365 ? "שנה" : `${d} ימים`, current: d === days }))}
      />

      <Card aria-labelledby="consents-totals">
        <CardHeader id="consents-totals" title="בתקופה" />
        <CardBody>
          <dl className="grid grid-cols-2 gap-4 text-md sm:grid-cols-4">
            <div>
              <dt className="text-sm text-ink-soft">הודעות שיצאו</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatNumber(totals.sent)}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">בקשות הסרה</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatNumber(totals.unsubscribes)}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">שיעור הסרה</dt>
              <dd className="text-xl font-semibold tabular-nums">{rateText(totals.unsubscribe_rate)}</dd>
            </div>
            <div>
              <dt className="text-sm text-ink-soft">תלונות</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatNumber(totals.complaints)}</dd>
            </div>
          </dl>
        </CardBody>
      </Card>

      <Table caption="לפי ערוץ שליחה">
        <thead>
          <Tr>
            <Th>ערוץ</Th>
            <Th>הודעות שיצאו</Th>
            <Th>בקשות הסרה</Th>
            <Th>תלונות</Th>
            <Th>שיעור הסרה</Th>
          </Tr>
        </thead>
        <tbody>
          {report.channels.map((row) => (
            <Tr key={row.channel}>
              <Td>{channelLabel(row.channel)}</Td>
              <Td className="tabular-nums">{formatNumber(row.sent)}</Td>
              <Td className="tabular-nums">{formatNumber(row.unsubscribes)}</Td>
              <Td className="tabular-nums">{formatNumber(row.complaints)}</Td>
              <Td className="tabular-nums">{rateText(row.unsubscribe_rate)}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>

      <Table caption="הסכמות שנרשמו, לפי ערוץ ומקור">
        <thead>
          <Tr>
            <Th>ערוץ</Th>
            <Th>מצב</Th>
            <Th>מקור</Th>
            <Th>כמה</Th>
          </Tr>
        </thead>
        <tbody>
          {report.consents.length === 0 ? (
            <Tr>
              <Td colSpan={4} className="text-ink-soft">
                לא נרשמו הסכמות בתקופה.
              </Td>
            </Tr>
          ) : (
            report.consents.map((row) => (
              <Tr key={`${row.channel}-${row.state}-${row.source}`}>
                <Td>{channelLabel(row.channel)}</Td>
                <Td>{isConsentState(row.state) ? STATE_LABELS[row.state] : row.state}</Td>
                <Td>{isConsentSource(row.source) ? SOURCE_LABELS[row.source] : row.source}</Td>
                <Td className="tabular-nums">{formatNumber(row.count)}</Td>
              </Tr>
            ))
          )}
        </tbody>
      </Table>

      <Table caption="רשימת החסימה: כתובות שנוספו, לפי ערוץ וסיבה">
        <thead>
          <Tr>
            <Th>ערוץ</Th>
            <Th>סיבה</Th>
            <Th>כמה</Th>
          </Tr>
        </thead>
        <tbody>
          {report.blocklist.length === 0 ? (
            <Tr>
              <Td colSpan={3} className="text-ink-soft">
                לא נוספו כתובות בתקופה.
              </Td>
            </Tr>
          ) : (
            report.blocklist.map((row) => (
              <Tr key={`${row.channel}-${row.reason}`}>
                <Td>{channelLabel(row.channel)}</Td>
                <Td>{isBlocklistReason(row.reason) ? BLOCKLIST_REASON_LABELS[row.reason] : row.reason}</Td>
                <Td className="tabular-nums">{formatNumber(row.count)}</Td>
              </Tr>
            ))
          )}
        </tbody>
      </Table>
    </div>
  );
}
