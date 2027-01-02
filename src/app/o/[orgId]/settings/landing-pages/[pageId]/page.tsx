import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { BackIcon } from "@/components/ui/icons";
import { getBusinessPageSource } from "@/features/business-page/queries";
import { QrImage } from "@/features/intake/components/qr-image";
import { logoPublicUrl } from "@/features/branding/logo";
import { deleteLandingPageAction, newLandingPageLinkAction } from "@/features/landing-pages/actions";
import { LandingImagePicker } from "@/features/landing-pages/components/landing-image-picker";
import { LandingPageEditor } from "@/features/landing-pages/components/landing-page-editor";
import { landingPagesSettingsPath, publicLandingPagePath } from "@/features/landing-pages/paths";
import { getLandingPage, landingPagesBlocked } from "@/features/landing-pages/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, listTeams, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";
import { encodeQr } from "@/lib/qr";
import { siteOrigin } from "@/lib/site-origin";

export const metadata: Metadata = { title: "דף נחיתה" };

type Props = { params: Promise<{ orgId: string; pageId: string }> };

/** CMP-06: one landing page: its link and QR code, its texts and settings, and removing it. Owners and admins only. */
export default async function LandingPageSettings({ params }: Props) {
  const { orgId, pageId } = await params;
  if (!isUuid(pageId)) notFound();
  const { role, canWrite } = await getOrgContext(orgId);
  if (!isAdminRole(role)) notFound();
  const [page, inPlan, members, teams, origin, source, blocked] = await Promise.all([
    getLandingPage(orgId, pageId),
    orgHasFeature(orgId, "landing_pages"),
    listMembers(orgId),
    listTeams(orgId),
    siteOrigin(),
    getBusinessPageSource(orgId),
    landingPagesBlocked(orgId),
  ]);
  if (!page) notFound();
  const people = members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ id: m.userId, name: m.name }));
  const link = `${origin}${publicLandingPagePath(page.token)}`;

  return (
    <div className="space-y-5">
      <Link href={landingPagesSettingsPath(orgId)} className="inline-flex items-center gap-1 text-sm text-accent-strong underline-offset-2 hover:underline">
        <BackIcon className="size-4" aria-hidden="true" />
        כל דפי הנחיתה
      </Link>
      <Card aria-labelledby="lp-edit-title">
        <CardHeader id="lp-edit-title" title={page.name} />
        <CardBody className="space-y-5">
          <div className="flex flex-wrap items-start gap-4 rounded-md border border-line bg-canvas p-3">
            <QrImage code={encodeQr(link)} label={`קוד QR לדף ${page.name}`} className="aspect-square w-32 shrink-0 rounded" />
            <div className="min-w-0 flex-1 space-y-2">
              <p className="text-md">{page.isActive ? <Badge tone="success">פעיל</Badge> : <Badge>כבוי</Badge>}</p>
              <p className="text-sm break-all" dir="ltr">
                <Link href={publicLandingPagePath(page.token)} className="text-accent-strong underline-offset-2 hover:underline" target="_blank">
                  {link}
                  <span className="sr-only"> (נפתח בחלון חדש)</span>
                </Link>
              </p>
              <p className="text-sm text-ink-soft">אפשר להוסיף לקישור פרמטרי קמפיין (utm_source, utm_campaign), והם יישמרו על הליד.</p>
              {canWrite ? (
                <ConfirmButton
                  variant="secondary"
                  title="ליצור קישור חדש לדף?"
                  description="הקישור הנוכחי וקודי ה-QR שהודפסו איתו יפסיקו לעבוד מיד. צריך להחליף אותם בכל מקום שבו פרסמתם אותם."
                  confirmLabel="יצירת קישור חדש"
                  action={newLandingPageLinkAction.bind(null, orgId, page.id)}
                >
                  קישור חדש
                </ConfirmButton>
              ) : null}
            </div>
          </div>
          {blocked ? (
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
              צוות מקסוז השבית זמנית את דפי הנחיתה של העסק. הדפים לא נפתחים ללקוחות עד שההשבתה תוסר. לפרטים פנו לתמיכה.
            </p>
          ) : null}
          {canWrite ? (
            <>
              <LandingImagePicker orgId={orgId} pageId={page.id} url={logoPublicUrl(page.imagePath)} alt={page.headline} />
              <LandingPageEditor orgId={orgId} page={page} members={people} teams={teams.map((t) => ({ id: t.id, name: t.name }))} inPlan={inPlan} source={{ phone: source.phone }} />
              <ActionButton
                action={deleteLandingPageAction.bind(null, orgId, page.id)}
                pendingText="מוחקים…"
                variant="danger-ghost"
                srLabel={page.name}
                confirm="למחוק את הדף? הקישור יפסיק לעבוד, והטופס שלו ייסגר. לידים שכבר הגיעו נשארים."
                confirmLabel="מחיקת הדף"
              >
                מחיקת הדף
              </ActionButton>
            </>
          ) : (
            <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לשנות את הדף כרגע.</p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
