import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { partnerLinkPath } from "@/features/landing/measure";
import { requireAgreement } from "@/features/legal/queries";
import { listMyOrganizations } from "@/features/onboarding/queries";
import { partnerHomePath } from "@/features/partner-home/model";
import { getPartnerHome } from "@/features/partner-home/queries";
import { partnerOrgStateText } from "@/features/platform/partners";
import { APP_NAME } from "@/lib/app";
import { requireUser } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import { siteOrigin } from "@/lib/site-origin";

export const metadata: Metadata = { title: `שותפים | ${APP_NAME}` };

/**
 * CHN-04, owner (1005) ב: a partner's own page. The person sees their personal link and the businesses that signed up
 * through it, with each one's state, plan and trial end. Read with the person's own session (public.partner_home); nothing
 * of the businesses' records.
 */
export default async function PartnerHomePage() {
  const user = await requireUser();
  await requireAgreement(partnerHomePath);
  const [home, origin, organizations] = await Promise.all([getPartnerHome(), siteOrigin(), listMyOrganizations(user.id)]);

  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-xl space-y-4 px-5 pt-6 pb-16 sm:pt-12">
        <div>
          <h1 className="text-2xl font-semibold">תוכנית השותפים</h1>
          <p className="mt-1 text-ink-soft">הקישור האישי שלכם והעסקים שנרשמו דרכו.</p>
        </div>
        {home === null ? (
          <p className="text-md text-ink-soft">לא הצלחנו לטעון את הנתונים. נסו שוב בעוד רגע.</p>
        ) : home.length === 0 ? (
          <p className="text-md text-ink-soft">החשבון הזה לא מחובר לשותף. אם אתם שותפים, פנו לצוות מקסוז כדי לחבר אותו.</p>
        ) : (
          home.map((partner) => (
            <Card key={partner.code} aria-labelledby={`partner-${partner.code}`}>
              <CardHeader id={`partner-${partner.code}`} title="הקישור האישי" />
              <CardBody className="space-y-4">
                <p className="text-sm break-all" dir="ltr">
                  {origin}
                  {partnerLinkPath(partner.code)}
                </p>
                <p className="text-sm text-ink-soft">
                  {partner.active
                    ? partner.trialExtraDays > 0
                      ? `עסק שנרשם דרך הקישור מקבל ${partner.trialExtraDays} ימי ניסיון נוספים.`
                      : "הקישור פעיל."
                    : "הקישור כבוי כרגע: הרשמה דרכו לא נספרת."}
                </p>
                <div>
                  <h2 className="mb-2 font-medium">{`עסקים שנרשמו (${partner.orgs.length.toLocaleString("he-IL")})`}</h2>
                  {partner.orgs.length === 0 ? (
                    <p className="text-sm text-ink-soft">עוד לא נרשמו עסקים דרך הקישור.</p>
                  ) : (
                    <ul className="divide-y divide-line">
                      {partner.orgs.map((o, i) => (
                        <li key={`${o.createdAt}-${i}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <span className="min-w-0 break-words">
                            {o.name ?? "עסק שנמחק"}
                            <span className="block text-sm text-ink-soft">
                              {`נרשם ${formatDate(o.createdAt)}`}
                              {o.planName ? ` · ${o.planName}` : ""}
                              {o.status === "trial" && o.trialEndsAt ? ` · הניסיון עד ${formatDate(o.trialEndsAt)}` : ""}
                            </span>
                          </span>
                          <Badge tone={o.deleted || o.status === "cancelled" || o.status === "suspended" ? "neutral" : o.status === "trial" ? "accent" : "success"}>
                            {partnerOrgStateText(o)}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </CardBody>
            </Card>
          ))
        )}
        {organizations.length > 0 ? (
          <p className="text-md">
            <Link href={paths.home} className="text-accent underline underline-offset-4 hover:text-accent-strong">
              לעסקים שלי
            </Link>
          </p>
        ) : (
          <p className="text-md">
            <Link href={`${paths.onboarding}?new=1`} className="text-accent underline underline-offset-4 hover:text-accent-strong">
              פתיחת עסק במקסוז
            </Link>
          </p>
        )}
      </main>
    </div>
  );
}
