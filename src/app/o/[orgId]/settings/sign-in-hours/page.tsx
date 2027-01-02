import type { Metadata } from "next";

import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { getOrgDeletionStatus } from "@/features/org-deletion/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { ClearSignInHoursForm, SignInHoursForm } from "@/features/sign-in-hours/components/sign-in-hours-form";
import { signInHoursLines } from "@/features/sign-in-hours/hours-text";
import { signInHoursSettingsPath } from "@/features/sign-in-hours/paths";
import { getSignInHours } from "@/features/sign-in-hours/queries";
import { getOrgHours } from "@/features/work-hours/queries";

export const metadata: Metadata = { title: "שעות כניסה" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<{ copy?: string }> };

// USR-15 (owner (1153) א): a separate setting from the business's working hours; no restriction by default
export default async function SignInHoursPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const { copy } = await searchParams;
  const context = await getOrgContext(orgId);
  const [hours, inPlan, deletion] = await Promise.all([
    getSignInHours(orgId),
    orgHasFeature(orgId, "access_restrictions"),
    getOrgDeletionStatus(orgId),
  ]);
  // like HEB-09: owners and admins change the hours also while the business is read-only, never while it is closed or
  // waiting for deletion (ADM-03; the database's app.org_write_blocked)
  const editable = isAdminRole(context.role) && !context.closed && !deletion.pending;
  const copying = copy === "1";
  const workingHours = copying ? await getOrgHours(orgId) : null;
  const initial = (copying ? workingHours : null) ?? hours ?? {};
  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-soft">
        אפשר להגביל את הכניסה למערכת לימים ולשעות מסוימים, לפי שעון העסק. ההגבלה חלה על מנהלי צוות, עובדים וצופים; בעלים ומנהלי
        מערכת נכנסים תמיד. זו הגדרה נפרדת משעות העבודה של העסק, שקובעות חלוקת לידים ותזכורות.
      </p>
      <Card aria-labelledby="sign-in-hours-title">
        <CardHeader id="sign-in-hours-title" title={hours ? "הכניסה מוגבלת לשעות האלה" : "אין הגבלת שעות"} />
        <CardBody className="space-y-4">
          {hours ? (
            <ul className="space-y-1 text-md text-ink-soft">
              {signInHoursLines(hours).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p className="text-md text-ink-soft">כל המשתמשים יכולים להיכנס בכל יום ובכל שעה.</p>
          )}
          {!inPlan ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              שעות כניסה אינן כלולות בחבילה הנוכחית{hours ? ", ולכן השעות השמורות לא נאכפות עכשיו. אפשר להסיר אותן." : "."}
            </p>
          ) : null}
          {!editable ? (
            <p className="text-sm text-ink-soft">רק בעלים ומנהלי מערכת יכולים לשנות את שעות הכניסה.</p>
          ) : (
            <>
              {inPlan ? (
                <>
                  {copying && !workingHours ? (
                    <p role="status" className="text-sm text-ink-soft">לעסק לא הוגדרו שעות עבודה, אז אין מה להעתיק.</p>
                  ) : null}
                  <ButtonLink variant="secondary" href={`${signInHoursSettingsPath(orgId)}?copy=1`}>
                    העתק משעות העבודה של העסק
                  </ButtonLink>
                  <SignInHoursForm key={copying ? "copy" : "saved"} orgId={orgId} initial={initial} />
                </>
              ) : null}
              {hours ? <ClearSignInHoursForm orgId={orgId} /> : null}
            </>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
