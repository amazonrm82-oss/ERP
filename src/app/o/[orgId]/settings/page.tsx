import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/ui/page-header";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { conversionMapSettingsPath } from "@/features/conversion-map/paths";
import { conversionMapNeedsFix } from "@/features/conversion-map/queries";
import { TARGET_REMOVED_REMINDER } from "@/features/conversion-map/rules";
import { getMyPermissions } from "@/features/permissions/queries";
import { getPrivacyOfficerId } from "@/features/privacy-officer/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { SettingsDirectory } from "@/features/settings/components/settings-directory";
import { settingsAccessFor } from "@/features/settings/sections";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "הגדרות" };

type Props = { params: Promise<{ orgId: string }> };

// FXU-13: the settings as one list in groups, instead of a row of tabs.
export default async function SettingsPage({ params }: Props) {
  const { orgId } = await params;
  const { canDelete, canWrite, role, user } = await getOrgContext(orgId);
  const admin = isAdminRole(role);
  const [priceLists, punchCards, granted, officerId] = await Promise.all([
    orgHasFeature(orgId, "price_lists"),
    orgHasFeature(orgId, "punch_cards"),
    getMyPermissions(orgId),
    getPrivacyOfficerId(orgId),
  ]);
  const privacyOfficer = officerId === user.id;
  // the owner also reaches the full export while the business is read-only; PRM-01: extra permissions
  const access = settingsAccessFor({ role, canWrite, canDelete, priceLists, punchCards, privacyOfficer, granted });
  // LEAD-06: a picked conversion target was deleted; owners and admins see it until someone chooses again
  const mappingNeedsFix = admin ? await conversionMapNeedsFix(orgId) : false;

  return (
    <>
      <PageHeader
        title="הגדרות"
        description="הגדרות העסק. ההגדרות האישיות שלכם נמצאות ב&quot;החשבון שלי&quot; בתפריט המשתמש."
        actions={<ScreenHelp orgId={orgId} screen="settings" />}
      />
      {mappingNeedsFix ? (
        <p role="note" className="mb-6 flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
          {TARGET_REMOVED_REMINDER}
          <Link href={conversionMapSettingsPath(orgId)} className="font-medium underline underline-offset-4">
            לבחירת שדה אחר
          </Link>
        </p>
      ) : null}
      <SettingsDirectory orgId={orgId} access={access} />
      <p className="text-sm text-ink-soft">
        <Link href={paths.settingsAccount(orgId)} className="text-accent underline underline-offset-4">
          החשבון שלי
        </Link>
        : סיסמה, אימות דו-שלבי, התראות ומכשירים מחוברים.
      </p>
    </>
  );
}
