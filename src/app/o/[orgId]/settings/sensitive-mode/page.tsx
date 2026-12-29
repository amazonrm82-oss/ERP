import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { TextLink } from "@/components/ui/text-link";
import { formatDayIn } from "@/features/lead-retention/model";
import { personalDataAccessLogPath } from "@/features/privacy-center/paths";
import { withoutSecondStep } from "@/features/privacy-center/summary";
import { SensitiveModeForm } from "@/features/sensitive-mode/components/sensitive-mode-form";
import { getSensitiveMode } from "@/features/sensitive-mode/queries";
import { SENSITIVE_MODE_TEXTS } from "@/features/sensitive-mode/texts";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, listMembersWithMfa } from "@/features/settings/queries";
import { getOrgContext, getUserNames } from "@/features/shell/queries";
import { formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "מצב מידע רגיש" };

type Props = { params: Promise<{ orgId: string }> };

// PRV-05: the business's sensitive information mode (two-step verification required, record views logged). Owners and
// admins switch it; privacy, so every plan. Read with the user's session.
export default async function SensitiveModePage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  if (!isAdminRole(context.role)) {
    return (
      <Card>
        <EmptyState kind="locked" title="פנו לבעלים של העסק" description={SENSITIVE_MODE_TEXTS.adminsOnly} />
      </Card>
    );
  }
  const [mode, members, withMfa] = await Promise.all([getSensitiveMode(orgId), listMembers(orgId), listMembersWithMfa(orgId)]);
  const names = await getUserNames([mode.by]);
  const byName = mode.by ? (names.get(mode.by) ?? null) : null;
  const noSecondStep = withoutSecondStep(members, withMfa);

  return (
    <div className="space-y-5">
      <p className="max-w-2xl text-sm text-ink-soft">{SENSITIVE_MODE_TEXTS.explain}</p>
      <Card aria-labelledby="sensitive-mode-title">
        <CardHeader
          id="sensitive-mode-title"
          title="מצב מידע רגיש"
          action={<Badge tone={mode.on ? "success" : "neutral"}>{mode.on ? "פעיל" : "כבוי"}</Badge>}
        />
        <CardBody className="space-y-4 text-md">
          {mode.on && mode.since ? (
            <p className="text-ink-soft">
              פעיל מאז {formatDayIn(mode.since, context.org.timeZone)}
              {byName ? `, הופעל על ידי ${byName}` : ""}.
            </p>
          ) : null}
          <p>
            <span className="font-semibold">אימות דו-שלבי: </span>
            {mode.requireMfa ? "חובה לכל המשתמשים בעסק." : "לא חובה בעסק כרגע. הפעלת המצב תהפוך אותו לחובה."}{" "}
            {noSecondStep > 0 ? `${formatNumber(noSecondStep)} משתמשים פעילים עדיין בלי אימות דו-שלבי.` : "לכל המשתמשים הפעילים יש אימות דו-שלבי."}
          </p>
          {mode.on ? null : <p className="text-sm text-ink-soft">{SENSITIVE_MODE_TEXTS.beforeOn}</p>}
          <p className="text-sm text-ink-soft">{SENSITIVE_MODE_TEXTS.retention}</p>
          <SensitiveModeForm orgId={orgId} on={mode.on} />
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <TextLink href={personalDataAccessLogPath(orgId)}>יומן הגישה למידע אישי</TextLink>
            <TextLink href={paths.settingsAccount(orgId)}>אימות דו-שלבי בחשבון שלי</TextLink>
          </p>
        </CardBody>
      </Card>
    </div>
  );
}
