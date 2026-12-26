import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { NpsSettingsForm } from "@/features/nps/components/nps-settings-form";
import { npsReportPath } from "@/features/nps/paths";
import { getNpsSettings } from "@/features/nps/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "סקר המלצה (NPS)" };

type Props = { params: Promise<{ orgId: string }> };

// RET-03: the survey's switch and period. Everyone reads; owners and admins change it (the plan key decides in the database).
export default async function NpsSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const [context, settings, hasKey] = await Promise.all([getOrgContext(orgId), getNpsSettings(orgId), orgHasFeature(orgId, "nps_surveys")]);
  const editable = isAdminRole(context.role) && hasKey;
  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-soft">
        שאלה אחת ללקוח: &quot;על סולם 0 עד 10, כמה סביר שתמליצו עלינו לחבר?&quot;. את הציון רושמים בכרטיס איש הקשר, והדוח מחשב את ה-NPS:
        אחוז הממליצים (9-10) פחות אחוז המלעיזים (0-6).
      </p>
      {!hasKey ? <p className="text-md text-ink-soft">סקר המלצה אינו כלול בחבילה הנוכחית.</p> : null}
      <Card aria-labelledby="nps-settings-title">
        <CardHeader id="nps-settings-title" title="הגדרות הסקר" />
        <CardBody className="space-y-4">
          {editable ? (
            <NpsSettingsForm orgId={orgId} enabled={settings.enabled} intervalMonths={settings.intervalMonths} />
          ) : (
            <dl className="grid gap-x-3 gap-y-1 text-md sm:grid-cols-[auto_1fr]">
              <dt className="font-medium">תזכורת חודשית</dt>
              <dd className="text-ink-soft">{settings.enabled ? "פעילה" : "כבויה"}</dd>
              <dt className="font-medium">לשאול שוב כל</dt>
              <dd className="text-ink-soft">{settings.intervalMonths} חודשים</dd>
            </dl>
          )}
          {hasKey && !isAdminRole(context.role) ? <p className="text-sm text-ink-soft">רק בעלים ומנהלי מערכת משנים את ההגדרות.</p> : null}
          {hasKey ? (
            <p className="text-sm">
              <Link href={npsReportPath(orgId)} className="text-accent-strong underline underline-offset-4">
                לדוח סקר ההמלצה
              </Link>
            </p>
          ) : null}
        </CardBody>
      </Card>
    </div>
  );
}
