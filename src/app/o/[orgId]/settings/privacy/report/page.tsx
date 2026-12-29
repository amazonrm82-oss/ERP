import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { TextLink } from "@/components/ui/text-link";
import { formatDayIn } from "@/features/lead-retention/model";
import { retentionSettingsPath } from "@/features/lead-retention/paths";
import { getRetentionStatus } from "@/features/lead-retention/queries";
import { PrintButton } from "@/features/print/components/print-button";
import { PrintHeader } from "@/features/print/components/print-header";
import { personalDataAccessLogPath } from "@/features/privacy-center/paths";
import { countOpenPrivacyRequests, countPastRetention, countRecentExports, listInactiveMembers } from "@/features/privacy-report/queries";
import { EXPORT_DAYS, INACTIVE_DAYS, membersWithoutSecondStep } from "@/features/privacy-report/report";
import { privacyRequestsPath } from "@/features/privacy-requests/paths";
import { sensitiveModePath } from "@/features/sensitive-mode/paths";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, listMembersWithMfa } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "דוח פרטיות" };

type Props = { params: Promise<{ orgId: string }> };

// PRK-05: the periodic privacy report, made when an owner or admin opens it, with their own session (the last sign-in
// time comes through one narrow definer). The monthly `system` notice carries the same counts and links here. Privacy,
// so every plan. Printable (GAP-11).
export default async function PrivacyReportPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  if (!isAdminRole(context.role)) {
    return (
      <Card>
        <EmptyState kind="locked" title="פנו לבעלים של העסק" description="רק בעלים ומנהלי מערכת רואים את דוח הפרטיות." />
      </Card>
    );
  }
  const zone = context.org.timeZone;
  // read once per request on the server
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const [members, withMfa, inactive, exports, openRequests, retention, terms] = await Promise.all([
    listMembers(orgId),
    listMembersWithMfa(orgId),
    listInactiveMembers(orgId),
    countRecentExports(orgId, now),
    countOpenPrivacyRequests(orgId),
    getRetentionStatus(orgId),
    getOrgTerms(orgId),
  ]);
  const pastRetention = retention.enabled && retention.months ? await countPastRetention(orgId, retention.months) : null;
  const nameOf = new Map(members.map((m) => [m.userId, m.name]));
  const noSecondStep = membersWithoutSecondStep(members, withMfa);

  return (
    <div className="space-y-5">
      <PrintHeader orgName={context.org.name} timeZone={zone} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink-soft">
          מה כדאי לבדוק החודש כדי לשמור על המידע האישי שבעסק. בתחילת כל חודש נשלחת לבעלים ולמנהלי המערכת התראה עם המספרים, והפרטים כאן.
        </p>
        <PrintButton label="הדפסת הדוח" />
      </div>
      <h1 className="hidden text-2xl font-semibold print:block">דוח פרטיות</h1>

      <Card aria-labelledby="report-inactive">
        <CardHeader id="report-inactive" title={`לא נכנסו ${formatNumber(INACTIVE_DAYS)} יום ויותר: ${formatNumber(inactive.length)}`} />
        <CardBody className="space-y-2 text-md">
          {inactive.length === 0 ? (
            <p className="text-ink-soft">כל המשתמשים הפעילים נכנסו לאחרונה.</p>
          ) : (
            <>
              <ul className="space-y-1">
                {inactive.map((row) => (
                  <li key={row.userId}>
                    {nameOf.get(row.userId) ?? "משתמש"}
                    <span className="text-sm text-ink-soft"> · {row.lastSignInAt ? `כניסה אחרונה ${formatDayIn(row.lastSignInAt, zone)}` : "לא נכנס אף פעם"}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-ink-soft">
                למי שכבר לא צריך גישה כדאי להשעות את המשתמש. <TextLink href={paths.settingsUsers(orgId)}>ניהול משתמשים</TextLink>
              </p>
            </>
          )}
        </CardBody>
      </Card>

      <Card aria-labelledby="report-mfa">
        <CardHeader id="report-mfa" title={`בלי אימות דו-שלבי: ${formatNumber(noSecondStep.length)}`} />
        <CardBody className="space-y-2 text-md">
          {noSecondStep.length === 0 ? (
            <p className="text-ink-soft">לכל המשתמשים הפעילים יש אימות דו-שלבי.</p>
          ) : (
            <>
              <ul className="space-y-1">
                {noSecondStep.map((m) => (
                  <li key={m.userId}>{m.name}</li>
                ))}
              </ul>
              <p className="text-sm text-ink-soft">
                אפשר לחייב אימות דו-שלבי לכל העסק, או להפעיל <TextLink href={sensitiveModePath(orgId)}>מצב מידע רגיש</TextLink>.
              </p>
            </>
          )}
        </CardBody>
      </Card>

      <Card aria-labelledby="report-exports">
        <CardHeader id="report-exports" title={`ייצואים ב-${formatNumber(EXPORT_DAYS)} הימים האחרונים: ${formatNumber(exports)}`} />
        <CardBody className="text-md">
          <TextLink href={`${personalDataAccessLogPath(orgId)}?kind=export`}>מי ייצא ומה, ביומן הגישה למידע אישי</TextLink>
        </CardBody>
      </Card>

      <Card aria-labelledby="report-retention">
        <CardHeader
          id="report-retention"
          title={pastRetention === null ? "מדיניות שמירה כבויה" : `${terms.lead.plural} שעברו את תקופת השמירה: ${formatNumber(pastRetention)}`}
        />
        <CardBody className="space-y-2 text-md">
          <p className="text-ink-soft">
            {pastRetention === null
              ? `${terms.lead.plural} נשמרים עד שמוחקים אותם. מדיניות שמירה מעבירה לסל המחזור ${terms.lead.plural} בלי קשר זמן רב.`
              : `${terms.lead.plural} בלי קשר ${formatNumber(retention.months ?? 0)} חודשים. הסבב הבא מודיע עליהם מראש ומעביר אותם לסל המחזור.`}
          </p>
          <TextLink href={retentionSettingsPath(orgId)}>מדיניות השמירה</TextLink>
        </CardBody>
      </Card>

      <Card aria-labelledby="report-requests">
        <CardHeader id="report-requests" title={`בקשות פרטיות פתוחות: ${formatNumber(openRequests)}`} />
        <CardBody className="text-md">
          <TextLink href={privacyRequestsPath(orgId)}>בקשות הפרטיות</TextLink>
        </CardBody>
      </Card>
    </div>
  );
}
