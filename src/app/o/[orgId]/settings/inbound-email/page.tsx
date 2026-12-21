import type { Metadata } from "next";
import Link from "next/link";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { setIntakeAddressAction } from "@/features/inbound-email/actions";
import { inboundEmailDomain, inboundEmailReady } from "@/features/inbound-email/providers/select";
import { getIntakeAddress } from "@/features/inbound-email/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "אימייל נכנס" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * CAP-14: the business's lead intake address. An email to it (also one forwarded from another mailbox) makes or matches a
 * lead through the same intake as the web forms, with the source "אימייל". Owners and admins switch it on, off, or make a new
 * address that replaces the old one at once. The personal BCC address (EML-03) is on the account page.
 * CAP-14 is on since the owner's approval (784) א; should its one switch (app.email_lead_intake_on()) ever be turned off by a
 * migration, the page says "בקרוב" and shows no address.
 */
export default async function InboundEmailPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  if (!isAdminRole(role)) {
    return (
      <Card aria-labelledby="ie-title">
        <CardHeader id="ie-title" title="אימייל נכנס" />
        <CardBody>
          <p className="text-md text-ink-soft">את כתובת האימייל לקליטת לידים מנהלים בעלי העסק ומנהלי המערכת.</p>
        </CardBody>
      </Card>
    );
  }
  const intake = await getIntakeAddress(orgId);
  if (!intake?.open) {
    return (
      <Card aria-labelledby="ie-title">
        <CardHeader id="ie-title" title="כתובת אימייל לקליטת לידים" />
        <CardBody className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">בקרוב</Badge>
          </div>
          <p className="text-md text-ink-soft">
            בקרוב תוכלו לקבל כתובת אימייל של העסק, שכל אימייל שנשלח אליה ייכנס למערכת כליד חדש. נעדכן כשהיא תיפתח.
          </p>
          <p className="text-sm text-ink-soft">
            כתובת אישית להעתק סמוי, שרושמת בציר הזמן אימיילים שאתם שולחים ללקוחות, נמצאת ב
            <Link href={paths.settingsAccount(orgId)} className="font-medium text-accent-strong underline-offset-4 hover:underline">
              &quot;החשבון שלי&quot;
            </Link>
            .
          </p>
        </CardBody>
      </Card>
    );
  }
  const domain = inboundEmailDomain();
  const ready = inboundEmailReady();
  const inPlan = intake?.inPlan ?? false;
  const address = intake?.localPart && domain ? `${intake.localPart}@${domain}` : null;

  return (
    <div className="space-y-6">
      <Card aria-labelledby="ie-title">
        <CardHeader id="ie-title" title="כתובת אימייל לקליטת לידים" />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            אימייל שנשלח לכתובת הזו, או שמעבירים אליה מתיבה אחרת, נכנס למערכת כליד עם המקור &quot;אימייל&quot;, ומתחלק לנציגים כמו לידים מהטפסים.
            הנושא והטקסט נשמרים בליד, וקבצים מצורפים לא נשמרים. כשמעבירים אימייל של לקוח, הליד נפתח על הכתובת שב&quot;השב אל&quot; אם יש כזו.
            אימייל של לקוח שכבר קיים במערכת מצורף אליו רק כשספק הדואר אימת את השולח; אחרת נרשמת אצלו פנייה חוזרת בלי תוכן האימייל.
          </p>
          {!inPlan ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              אימייל נכנס אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב&quot;הגדרות &gt; חבילה ושימוש&quot;, ושם גם איך מגדילים את
              החבילה.
            </p>
          ) : !ready ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              קליטת אימייל עוד לא הופעלה במערכת. אפשר להכין את הכתובת, ונעדכן כשיהיה אפשר לשלוח אליה.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-md">
            <Badge tone={intake?.active ? "success" : "neutral"}>{intake?.active ? "פעילה" : "כבויה"}</Badge>
            {address ? (
              <span dir="ltr" className="font-mono text-sm break-all select-all">
                {address}
              </span>
            ) : null}
          </div>
          {!canWrite ? (
            <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לשנות את הכתובת.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {intake?.active ? (
                <>
                  <ActionButton
                    action={setIntakeAddressAction.bind(null, orgId, "renew")}
                    pendingText="יוצרים כתובת…"
                    disabled={!inPlan}
                    confirm="ליצור כתובת חדשה? הכתובת הנוכחית תפסיק לקבל אימיילים מיד."
                    confirmLabel="כתובת חדשה"
                  >
                    כתובת חדשה
                  </ActionButton>
                  <ActionButton
                    action={setIntakeAddressAction.bind(null, orgId, "off")}
                    pendingText="מכבים…"
                    variant="danger-ghost"
                    confirm="לכבות את הכתובת? אימיילים שיגיעו אליה לא ייקלטו."
                    confirmLabel="כיבוי הכתובת"
                  >
                    כיבוי הכתובת
                  </ActionButton>
                </>
              ) : (
                <ActionButton action={setIntakeAddressAction.bind(null, orgId, "on")} pendingText="מפעילים…" variant="primary" disabled={!inPlan}>
                  הפעלת הכתובת
                </ActionButton>
              )}
            </div>
          )}
          <p className="text-sm text-ink-soft">
            כתובת אישית להעתק סמוי, שרושמת בציר הזמן אימיילים שאתם שולחים ללקוחות, נמצאת ב
            <Link href={paths.settingsAccount(orgId)} className="font-medium text-accent-strong underline-offset-4 hover:underline">
              &quot;החשבון שלי&quot;
            </Link>
            .
          </p>
          <p className="text-sm text-ink-soft">
            {ready
              ? "תשובות של לקוחות לאימיילים שהמערכת שולחת חוזרות למערכת, נשמרות ברשומה שהאימייל נשלח ממנה ומועברות גם לאימייל של מי ששלח אותו (או של האחראי על הרשומה). תשובה שאי אפשר לשייך לרשומה לא נשמרת."
              : "עד שקליטת האימייל תופעל, תשובות של לקוחות לאימיילים מהמערכת מגיעות ישירות לאימייל של מי ששלח אותם."}
          </p>
        </CardBody>
      </Card>
    </div>
  );
}
