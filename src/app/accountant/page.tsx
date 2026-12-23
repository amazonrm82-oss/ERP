import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ForwardIcon } from "@/components/ui/icons";
import { Wordmark } from "@/components/wordmark";
import { AnswerInvitationButtons } from "@/features/accountant/components/answer-buttons";
import { accountantHomePath, accountantOrgPath } from "@/features/accountant/paths";
import { getAccountantHome } from "@/features/accountant/queries";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { requireAgreement } from "@/features/legal/queries";
import { APP_NAME } from "@/lib/app";
import { requireUser } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: `רואה חשבון | ${APP_NAME}` };

/**
 * CHN-03: the accountant's home, outside any business: invitations addressed to the person's sign-in email (accepted with
 * two-step verification) and the businesses whose documents, payments and ledger they read.
 */
export default async function AccountantHomePage() {
  await requireUser();
  await requireAgreement(accountantHomePath);
  const home = await getAccountantHome();
  const mfaHref = `${paths.loginMfa}?next=${encodeURIComponent(accountantHomePath)}`;

  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-xl space-y-4 px-5 pt-6 pb-16 sm:pt-12">
        <div>
          <h1 className="text-2xl font-semibold">רואה חשבון</h1>
          <p className="mt-1 text-ink-soft">גישת קריאה למסמכים, לתשלומים ולכרטסת של העסקים שהזמינו אתכם.</p>
        </div>

        {home.invitations.length > 0 ? (
          <Card aria-labelledby="accountant-invitations">
            <CardHeader id="accountant-invitations" title="הזמנות שמחכות לכם" />
            <CardBody className="space-y-4">
              <p className="text-md text-ink-soft">
                כדי לאשר הזמנה צריך להיות מחוברים עם אימות דו-שלבי.{" "}
                <Link href={mfaHref} className="text-accent-strong underline underline-offset-4">
                  כניסה עם אימות דו-שלבי
                </Link>
              </p>
              <ul className="divide-y divide-line">
                {home.invitations.map((invitation) => (
                  <li key={invitation.id} className="space-y-2 py-3">
                    <p className="font-medium">{invitation.name}</p>
                    <p className="text-sm text-ink-soft">{`בתוקף עד ${formatDate(invitation.expires_at)}`}</p>
                    <AnswerInvitationButtons grantId={invitation.id} />
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        ) : null}

        {home.businesses.length > 0 ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {home.businesses.map((business) => (
              <li key={business.id}>
                <Link href={accountantOrgPath(business.organization_id)} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 hover:bg-canvas">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{business.name}</span>
                    <span className="block text-sm text-ink-soft">
                      {business.reason === "closed" ? "העסק סגור כרגע" : business.reason === "plan" ? "לא כלול בחבילה של העסק כרגע" : `גישה מ-${formatDate(business.accepted_at)}`}
                    </span>
                  </span>
                  <ForwardIcon className="size-5 shrink-0 text-ink-soft" />
                </Link>
              </li>
            ))}
          </ul>
        ) : null}

        {home.invitations.length === 0 && home.businesses.length === 0 ? (
          <Card>
            <CardBody>
              <p className="text-md text-ink-soft">
                אין כרגע עסקים שהזמינו אתכם. בעל העסק מזמין רואה חשבון בהגדרות העסק, לפי כתובת האימייל שאיתה אתם נכנסים.
              </p>
            </CardBody>
          </Card>
        ) : null}

        <p className="text-md">
          <Link href={paths.home} className="text-accent underline underline-offset-4 hover:text-accent-strong">
            לעסקים שלי
          </Link>
        </p>
      </main>
    </div>
  );
}
