import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ForwardIcon } from "@/components/ui/icons";
import { Wordmark } from "@/components/wordmark";
import { accountantHomePath } from "@/features/accountant/paths";
import { getAccountantHome } from "@/features/accountant/queries";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { overviewOffered } from "@/features/multi-business/model";
import { businessesOverviewPath } from "@/features/multi-business/paths";
import { listMfaBlockedOrganizations, listMyOrganizations } from "@/features/onboarding/queries";
import { partnerHomePath } from "@/features/partner-home/model";
import { getPartnerHome } from "@/features/partner-home/queries";
import { requireAgreement } from "@/features/legal/queries";
import { getPlatformMe } from "@/features/platform/queries";
import { ROLE_LABELS } from "@/features/shell/labels";
import { listClosedOrganizations } from "@/features/shell/queries";
import { outsideHoursPath } from "@/features/sign-in-hours/paths";
import { listBlockedByHours } from "@/features/sign-in-hours/queries";
import { APP_NAME } from "@/lib/app";
import { requireUser } from "@/lib/auth";
import { paths } from "@/lib/paths";

// The title template of the root layout does not apply to the root page itself.
export const metadata: Metadata = { title: `בחירת עסק | ${APP_NAME}` };

// Entry point after sign-in: no business -> onboarding, one -> straight in,
// several -> pick one.
export default async function RootPage() {
  const user = await requireUser();
  await requireAgreement(paths.home);
  const organizations = await listMyOrganizations(user.id);

  const [blocked, closed, accountant, partner, outside] = await Promise.all([listMfaBlockedOrganizations(), listClosedOrganizations(), getAccountantHome(), getPartnerHome(), listBlockedByHours()]);
  // CHN-04 (1005) ב: a partner of Mexuz (a failed read counts as none). (1023) ב: a partner with one business goes straight
  // in as before (the account menu links the partner page); one with no business lands on the partner page
  const isPartner = (partner?.length ?? 0) > 0;
  // CHN-03: an accountant of other businesses (or invited to be one)
  const isAccountant = accountant.invitations.length > 0 || accountant.businesses.length > 0;
  const mfaHref = (orgId: string) => `${paths.loginMfa}?next=${encodeURIComponent(paths.org(orgId))}`;
  if (organizations.length === 0 && closed.length === 0 && blocked.length > 0) {
    redirect(mfaHref(blocked[0].id));
  }
  // USR-15: a business closed to the person by its sign-in hours right now shows only its "outside hours" screen
  if (organizations.length === 0 && closed.length === 0 && blocked.length === 0 && outside.length === 1) {
    redirect(outsideHoursPath(outside[0].id));
  }
  if (organizations.length === 0 && closed.length === 0 && outside.length === 0 && isAccountant) {
    redirect(accountantHomePath);
  }
  if (organizations.length === 0 && closed.length === 0 && outside.length === 0 && isPartner) {
    redirect(partnerHomePath);
  }
  if (organizations.length === 0 && closed.length === 0 && outside.length === 0) {
    // platform staff without a business of their own go to the admin panel
    redirect((await getPlatformMe()) ? paths.admin : paths.onboarding);
  }
  if (organizations.length === 1 && blocked.length === 0 && closed.length === 0 && outside.length === 0 && !isAccountant) {
    redirect(paths.org(organizations[0].id));
  }
  // BIL-09: a business closed until payment shows nothing but its closed screen
  if (organizations.length === 0 && blocked.length === 0 && closed.length === 1) {
    redirect(paths.orgSuspended(closed[0].id));
  }

  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-md px-5 pt-6 pb-16 sm:pt-12">
        <h1 className="text-2xl font-semibold">לאיזה עסק להיכנס?</h1>
        <p className="mt-1 mb-6 text-ink-soft">החשבון שלכם משויך לכמה עסקים.</p>
        <ul className="divide-y divide-line rounded-lg border border-line">
          {organizations.map((org) => (
            <li key={org.id}>
              <Link
                href={paths.org(org.id)}
                className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-canvas"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{org.name}</span>
                  <span className="block text-sm text-ink-soft">{ROLE_LABELS[org.role]}</span>
                </span>
                <ForwardIcon className="size-5 shrink-0 text-ink-soft" />
              </Link>
            </li>
          ))}
          {closed.map((org) => (
            <li key={org.id}>
              <Link href={paths.orgSuspended(org.id)} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-canvas">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{org.name}</span>
                  <span className="block text-sm text-ink-soft">הגישה סגורה עד לתשלום</span>
                </span>
                <ForwardIcon className="size-5 shrink-0 text-ink-soft" />
              </Link>
            </li>
          ))}
          {outside.map((org) => (
            <li key={org.id}>
              <Link href={outsideHoursPath(org.id)} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-canvas">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{org.name}</span>
                  <span className="block text-sm text-ink-soft">מחוץ לשעות הכניסה של העסק</span>
                </span>
                <ForwardIcon className="size-5 shrink-0 text-ink-soft" />
              </Link>
            </li>
          ))}
          {blocked.map((org) => (
            <li key={org.id}>
              <Link href={mfaHref(org.id)} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-canvas">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{org.name}</span>
                  <span className="block text-sm text-ink-soft">העסק דורש אימות דו-שלבי</span>
                </span>
                <ForwardIcon className="size-5 shrink-0 text-ink-soft" />
              </Link>
            </li>
          ))}
        </ul>
        {/* CHN-06, owner (951) ב: a person in several businesses sees all of them on one screen */}
        {overviewOffered(organizations, closed.map((c) => c.id)) ? (
          <p className="mt-6 text-md">
            <Link href={businessesOverviewPath} className="text-accent underline underline-offset-4 hover:text-accent-strong">
              כל העסקים שלי במסך אחד: התראות, משימות וכסף שמחכה
            </Link>
          </p>
        ) : null}
        {isAccountant ? (
          <p className="mt-6 text-md">
            <Link href={accountantHomePath} className="text-accent underline underline-offset-4 hover:text-accent-strong">
              העסקים שלי כרואה חשבון
            </Link>
          </p>
        ) : null}
        {isPartner ? (
          <p className="mt-6 text-md">
            <Link href={partnerHomePath} className="text-accent underline underline-offset-4 hover:text-accent-strong">
              תוכנית השותפים: הקישור שלי והעסקים שנרשמו דרכו
            </Link>
          </p>
        ) : null}
        <p className="mt-6 text-md">
          <Link href={`${paths.onboarding}?new=1`} className="text-accent underline underline-offset-4 hover:text-accent-strong">
            הוספת עסק חדש
          </Link>
        </p>
      </main>
    </div>
  );
}
