import type { Metadata } from "next";
import Link from "next/link";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { setIntakeAddressAction, setSharedInboxAction, setSharedInboxTicketsAction } from "@/features/inbound-email/actions";
import { INBOX_TICKET_HINT, INBOX_TICKET_LABEL } from "@/features/tickets/auto-open";
import { inboundEmailDomain, inboundEmailReady } from "@/features/inbound-email/providers/select";
import { SharedInboxForm } from "@/features/inbound-email/components/shared-inbox-form";
import { getIntakeAddress, getSharedInboxes, type SharedInboxes } from "@/features/inbound-email/queries";
import { listTeams } from "@/features/settings/queries";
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
  const [intake, shared, teams] = await Promise.all([getIntakeAddress(orgId), getSharedInboxes(orgId), listTeams(orgId)]);
  // EML-07: the shared inboxes, under the intake address
  const sharedCard = (
    <SharedInboxesCard
      orgId={orgId}
      shared={shared}
      teams={teams.map((team) => ({ id: team.id, name: team.name }))}
      canWrite={canWrite}
      domain={inboundEmailDomain()}
    />
  );
  if (!intake?.open) {
    return (
      <div className="space-y-6">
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
        {sharedCard}
      </div>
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
      {sharedCard}
    </div>
  );
}

function assignText(inbox: SharedInboxes["items"][number], teams: { id: string; name: string }[]): string {
  if (inbox.assignMode === "none") return "בלי חלוקה: משייכים ידנית בתיבת השיחות";
  const team = inbox.teamId ? teams.find((t) => t.id === inbox.teamId) : null;
  return team ? `שיחות חדשות מתחלקות בתורות בצוות ${team.name}` : "שיחות חדשות מתחלקות בתורות בין כל הצוות";
}

/**
 * EML-07: the business's shared inboxes (like info@). Mail to one goes into the conversation inbox: a new sender becomes a lead
 * (source "אימייל"), a known one is matched like the lead intake address, and a new conversation goes in turn to a member.
 */
function SharedInboxesCard({
  orgId,
  shared,
  teams,
  canWrite,
  domain,
}: {
  orgId: string;
  shared: SharedInboxes | null;
  teams: { id: string; name: string }[];
  canWrite: boolean;
  domain: string | null;
}) {
  if (!shared) return null;
  const { inPlan, max, activeCount, items, ticketsInPlan } = shared;
  return (
    <Card aria-labelledby="si-title">
      <CardHeader id="si-title" title="תיבות משותפות" />
      <CardBody className="space-y-4">
        <p className="text-md text-ink-soft">
          כתובת משותפת לעסק, כמו info@. מעבירים אליה את הדואר של התיבה הקיימת, וכל אימייל של לקוח נכנס לתיבת השיחות במערכת. שולח חדש נפתח
          כליד עם המקור של התיבה, למשל &quot;אימייל: info&quot;, כדי שדוח המקורות יראה כל תיבה בנפרד. לקוח קיים מקבל את האימייל ברשומה שלו רק כשספק הדואר אימת את השולח. שיחה חדשה מתחלקת בתורות לחברי
          הצוות, ועונים לה מהשיחה עצמה.
        </p>
        {!inPlan ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            תיבה משותפת אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את החבילה ב&quot;הגדרות &gt; חבילה ושימוש&quot;.
          </p>
        ) : null}
        {items.length === 0 ? <p className="text-md text-ink-soft">עוד אין תיבה משותפת.</p> : null}
        {items.length > 0 ? (
          <ul className="space-y-4">
            {items.map((inbox) => {
              const address = inbox.localPart && domain ? `${inbox.localPart}@${domain}` : null;
              return (
                <li key={inbox.id} className="space-y-3 rounded-md border border-line p-3">
                  <div className="flex flex-wrap items-center gap-2 text-md">
                    <span className="font-medium">{inbox.label}</span>
                    <Badge tone={inbox.active ? "success" : "neutral"}>{inbox.active ? "פעילה" : "כבויה"}</Badge>
                    {address ? (
                      <span dir="ltr" className="font-mono text-sm break-all select-all">
                        {address}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm text-ink-soft">{assignText(inbox, teams)}</p>
                  {inbox.teamRemoved ? (
                    <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
                      הצוות נמחק, החלוקה כובתה. בחרו חלוקה חדשה ושמרו.
                    </p>
                  ) : null}
                  {inbox.opensTickets ? <p className="text-sm text-ink-soft">{INBOX_TICKET_LABEL}.</p> : null}
                  {canWrite ? (
                    <>
                      <SharedInboxForm orgId={orgId} teams={teams} inbox={inbox} disabled={!inPlan} />
                      <div className="flex flex-wrap gap-2">
                        {inbox.active ? (
                          <>
                            <ActionButton
                              action={setSharedInboxAction.bind(null, orgId, inbox.id, "renew")}
                              pendingText="יוצרים כתובת…"
                              disabled={!inPlan}
                              confirm="ליצור כתובת חדשה לתיבה? הכתובת הנוכחית תפסיק לקבל אימיילים מיד."
                              confirmLabel="כתובת חדשה"
                              srLabel={inbox.label}
                            >
                              כתובת חדשה
                            </ActionButton>
                            <ActionButton
                              action={setSharedInboxAction.bind(null, orgId, inbox.id, "off")}
                              pendingText="מכבים…"
                              variant="danger-ghost"
                              confirm="לכבות את התיבה? אימיילים שיגיעו אליה לא ייקלטו."
                              confirmLabel="כיבוי התיבה"
                              srLabel={inbox.label}
                            >
                              כיבוי התיבה
                            </ActionButton>
                          </>
                        ) : (
                          <>
                            <ActionButton
                              action={setSharedInboxAction.bind(null, orgId, inbox.id, "on")}
                              pendingText="מפעילים…"
                              variant="primary"
                              disabled={!inPlan || activeCount >= max}
                              srLabel={inbox.label}
                            >
                              הפעלת התיבה
                            </ActionButton>
                            <ActionButton
                              action={setSharedInboxAction.bind(null, orgId, inbox.id, "renew")}
                              pendingText="יוצרים כתובת…"
                              disabled={!inPlan || activeCount >= max}
                              srLabel={inbox.label}
                            >
                              הפעלה עם כתובת חדשה
                            </ActionButton>
                          </>
                        )}
                        {/* TKT-02: switching off needs no key; switching on needs the tickets key */}
                        {inbox.opensTickets ? (
                          <ActionButton
                            action={setSharedInboxTicketsAction.bind(null, orgId, inbox.id, false)}
                            pendingText="שומרים…"
                            srLabel={inbox.label}
                          >
                            בלי פניות לשירות
                          </ActionButton>
                        ) : ticketsInPlan ? (
                          <ActionButton
                            action={setSharedInboxTicketsAction.bind(null, orgId, inbox.id, true)}
                            pendingText="שומרים…"
                            confirm={INBOX_TICKET_HINT}
                            confirmLabel="פתיחת פניות לשירות"
                            srLabel={inbox.label}
                          >
                            פתיחת פנייה לשירות מכל אימייל
                          </ActionButton>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {!canWrite ? (
          <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לשנות את התיבות.</p>
        ) : inPlan && activeCount < max ? (
          <div className="space-y-2">
            <h3 className="text-md font-medium">תיבה חדשה</h3>
            <SharedInboxForm orgId={orgId} teams={teams} />
          </div>
        ) : inPlan ? (
          <p className="text-sm text-ink-soft">
            אפשר עד {max} תיבות פעילות לעסק. כדי להוסיף תיבה או להפעיל תיבה כבויה, כבו קודם אחת מהתיבות הפעילות.
          </p>
        ) : null}
      </CardBody>
    </Card>
  );
}
