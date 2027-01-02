import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { NewLandingPageForm } from "@/features/landing-pages/components/new-landing-page-form";
import { landingPageEditPath, publicLandingPagePath } from "@/features/landing-pages/paths";
import { landingPagesBlocked, listLandingPages } from "@/features/landing-pages/queries";
import { landingTemplate } from "@/features/landing-pages/templates";
import { isAdminRole } from "@/features/settings/permissions";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { siteOrigin } from "@/lib/site-origin";

export const metadata: Metadata = { title: "דפי נחיתה" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * CMP-06 (owner (1139) ב): landing pages from fixed templates, under our own address (no domain of the business), each with a
 * lead form whose inquiries come in as leads. Owners and admins only.
 */
export default async function LandingPagesSettings({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  if (!isAdminRole(role)) {
    return (
      <Card aria-labelledby="lp-title">
        <CardHeader id="lp-title" title="דפי נחיתה" />
        <CardBody>
          <p className="text-md text-ink-soft">את דפי הנחיתה מנהלים בעלי העסק ומנהלי המערכת.</p>
        </CardBody>
      </Card>
    );
  }
  const [inPlan, pages, origin, blocked] = await Promise.all([orgHasFeature(orgId, "landing_pages"), listLandingPages(orgId), siteOrigin(), landingPagesBlocked(orgId)]);

  return (
    <div className="space-y-5">
      <Card aria-labelledby="lp-title">
        <CardHeader id="lp-title" title="דפי נחיתה" />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            דף לקמפיין או למבצע, מתוך תבנית מוכנה: כותרת, כמה קטעי טקסט וטופס. מי שממלא את הטופס נכנס כליד, עם פרמטרי הקמפיין שלו. הלוגו, הצבע
            ושם העסק נלקחים מפרטי העסק, ואפשר להוסיף לכל דף תמונה אחת. הדף נמצא בכתובת של מקסוז, והוא לא שומר עוגיות ולא מזהה את הגולשים.
          </p>
          {blocked ? (
            // (1159) א: the platform's emergency switch
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
              צוות מקסוז השבית זמנית את דפי הנחיתה של העסק. הדפים לא נפתחים ללקוחות עד שההשבתה תוסר. לפרטים פנו לתמיכה.
            </p>
          ) : null}
          {!inPlan ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              דפי נחיתה אינם כלולים בחבילה הנוכחית.
            </p>
          ) : !canWrite ? (
            <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר ליצור או לשנות דפים.</p>
          ) : (
            <NewLandingPageForm orgId={orgId} />
          )}
        </CardBody>
      </Card>

      {pages.length > 0 ? (
        <Card aria-labelledby="lp-list">
          <CardHeader id="lp-list" title="הדפים של העסק" />
          <CardBody>
            <ul className="divide-y divide-line">
              {pages.map((page) => (
                <li key={page.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium break-words">
                      <Link href={landingPageEditPath(orgId, page.id)} className="text-accent-strong underline-offset-2 hover:underline">
                        {page.name}
                      </Link>
                    </p>
                    <p className="text-sm text-ink-soft break-words">
                      {landingTemplate(page.template).label} · {page.headline}
                    </p>
                    <p className="text-sm break-all" dir="ltr">
                      {`${origin}${publicLandingPagePath(page.token)}`}
                    </p>
                  </div>
                  {page.isActive ? <Badge tone="success">פעיל</Badge> : <Badge>כבוי</Badge>}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
