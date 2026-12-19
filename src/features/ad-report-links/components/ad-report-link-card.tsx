import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDate, zonedIso } from "@/lib/format";

import { listAdReportLinks } from "../queries";
import { AdReportLinkPanel } from "./ad-report-link-panel";

const AD_REPORT_LINK_MAX = 20;
const day = (date: string) => formatDate(zonedIso(date, "12:00:00"));

type Props = { orgId: string; range: { from: string; to: string }; periodText: string; leadsWord: string; costsShared: boolean };

/**
 * ADS-06: the "שיתוף קישור" card under the ad performance report, for owners and admins (the page shows it only to them; the
 * database refuses anyone else). A failed list read shows a line, never breaks the report.
 */
export async function AdReportLinkCard({ orgId, range, periodText, leadsWord, costsShared }: Props) {
  const links = await listAdReportLinks(orgId);
  return (
    <Card aria-labelledby="ad-report-share">
      <CardHeader id="ad-report-share" title="שיתוף קישור" />
      <CardBody>
        <AdReportLinkPanel
          orgId={orgId}
          range={range}
          periodText={periodText}
          max={AD_REPORT_LINK_MAX}
          leadsWord={leadsWord}
          costsShared={costsShared}
          links={
            links === null
              ? null
              : links.map((l) => ({
                  ...l,
                  periodText: `${day(l.periodFrom)} עד ${day(l.periodTo)}`,
                  createdText: formatDate(l.createdAt),
                  expiresText: formatDate(l.expiresAt),
                }))
          }
        />
      </CardBody>
    </Card>
  );
}
