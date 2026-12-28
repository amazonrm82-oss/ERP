import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, listTeams, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getAutoReplySettings } from "@/features/whatsapp/auto-reply-queries";
import { deleteNumberAction, setNumberStatusAction } from "@/features/whatsapp/cloud/actions";
import { AutoReplyCard } from "@/features/whatsapp/components/auto-reply-card";
import { ConnectNumberForm, ReplaceNumberTokenForm } from "@/features/whatsapp/cloud/components/connect-number-form";
import { listWhatsAppConnections, type WhatsAppConnection } from "@/features/whatsapp/cloud/queries";
import { whatsappCloudProvider } from "@/features/whatsapp/cloud/select";
import { CloudTemplatesCard } from "@/features/whatsapp/cloud/components/cloud-templates-card";
import { listCloudTemplates } from "@/features/whatsapp/cloud/template-queries";
import { WhatsAppWalletCard } from "@/features/whatsapp-wallet/components/whatsapp-wallet-card";
import { getWhatsAppWallet } from "@/features/whatsapp-wallet/queries";
import { showWhatsAppWallet } from "@/features/whatsapp-wallet/wallet";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "WhatsApp Business" };

type Props = { params: Promise<{ orgId: string }> };

const STATUS: Record<WhatsAppConnection["status"], { label: string; tone: BadgeTone }> = {
  connected: { label: "מחובר", tone: "success" },
  pending: { label: "ממתין לטוקן", tone: "neutral" },
  disconnected: { label: "מנותק", tone: "neutral" },
  error: { label: "WhatsApp לא מקבלת את הטוקן", tone: "danger" },
};

/**
 * WA-02 / WA-03 (owner (523) א): the business's official WhatsApp numbers (WhatsApp Cloud API). Owners and admins connect a
 * number (its access token is stored encrypted, INT-02). Messages to the number are kept on the customer's record; a number
 * the business does not know comes in as a new lead through the normal distribution, source "WhatsApp".
 */
export default async function WhatsAppSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const { role, canWrite } = await getOrgContext(orgId);
  if (!isAdminRole(role)) {
    return (
      <Card aria-labelledby="wa-title">
        <CardHeader id="wa-title" title="WhatsApp Business" />
        <CardBody>
          <p className="text-md text-ink-soft">את החיבור ל-WhatsApp מנהלים בעלי העסק ומנהלי המערכת.</p>
        </CardBody>
      </Card>
    );
  }
  const [inPlan, connections, wallet, templates, autoReply, teams, members] = await Promise.all([
    orgHasFeature(orgId, "whatsapp_inbox"),
    listWhatsAppConnections(orgId),
    getWhatsAppWallet(orgId),
    listCloudTemplates(orgId),
    getAutoReplySettings(orgId),
    listTeams(orgId),
    listMembers(orgId),
  ]);
  const ready = whatsappCloudProvider() !== null && currentSecretKey() !== null;
  const editable = canWrite && inPlan;

  return (
    <div className="space-y-6">
      <Card aria-labelledby="wa-title">
        <CardHeader id="wa-title" title="WhatsApp Business" />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            חיבור רשמי של מספר WhatsApp עסקי. הודעה שמגיעה למספר נשמרת בציר הזמן של איש הקשר או הליד. הודעה ממספר שלא מוכר לעסק נכנסת כליד חדש
            עם המקור &quot;WhatsApp&quot;, לפי חלוקת הלידים הרגילה. ליד שהגיע ממודעה של &quot;לחצו לשיחה ב-WhatsApp&quot; נשמר עם פרטי המודעה.
          </p>
          <p className="text-sm text-ink-soft">
            מכרטיס הלקוח אפשר לשלוח הודעה מהמספר המחובר (&quot;WhatsApp מהמערכת&quot;): טקסט חופשי עד 24 שעות מההודעה האחרונה של הלקוח, ואחר כך רק
            תבנית מאושרת. כל הודעה נגבית מארנק ה-WhatsApp. הכפתור &quot;WhatsApp&quot; ברשומה ממשיך לפתוח את השיחה בטלפון שלכם.
          </p>
          {!inPlan ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              חיבור WhatsApp אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב&quot;הגדרות &gt; חבילה ושימוש&quot;, ושם גם איך מגדילים את החבילה.
            </p>
          ) : !ready ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              החיבור ל-WhatsApp עוד לא הופעל במערכת. נעדכן כשיהיה אפשר לחבר מספר.
            </p>
          ) : !canWrite ? (
            <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לחבר מספרים או לשנות אותם.</p>
          ) : (
            <ConnectNumberForm orgId={orgId} />
          )}
        </CardBody>
      </Card>

      {connections.map((connection) => {
        const live = connection.status === "connected" || connection.status === "error";
        // question 752: until the server proves the business holds the number, no message is taken (fail closed)
        const status = live && !connection.verifiedAt ? { label: "ממתין לאימות", tone: "warning" as BadgeTone } : STATUS[connection.status];
        const titleId = `wa-${connection.id}`;
        return (
          <Card key={connection.id} aria-labelledby={titleId}>
            <CardHeader id={titleId} title={connection.name} />
            <CardBody className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-md">
                <Badge tone={status.tone}>{status.label}</Badge>
                {connection.displayPhone ? (
                  <span className="text-sm text-ink-soft">
                    המספר: <span dir="ltr">{connection.displayPhone}</span>
                  </span>
                ) : null}
                <span className="text-sm text-ink-soft">
                  מזהה המספר: <span dir="ltr">{connection.phoneNumberId}</span>
                </span>
              </div>
              {live && !connection.verifiedAt ? (
                <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
                  ממתין לאימות החיבור, הודעות עדיין לא נקלטות.
                </p>
              ) : null}
              {canWrite ? (
                <div className="space-y-3">
                  {ready && editable ? <ReplaceNumberTokenForm orgId={orgId} integrationId={connection.id} /> : null}
                  <div className="flex flex-wrap gap-2">
                    {connection.status === "connected" || connection.status === "error" ? (
                      <ActionButton
                        action={setNumberStatusAction.bind(null, orgId, connection.id, false)}
                        pendingText="מנתקים…"
                        srLabel={connection.name}
                        confirm="לנתק את המספר? הודעות חדשות אליו לא ייכנסו למערכת עד שתחברו אותו שוב."
                        confirmLabel="ניתוק המספר"
                      >
                        ניתוק המספר
                      </ActionButton>
                    ) : connection.status === "disconnected" && connection.secretSetAt && editable ? (
                      <ActionButton action={setNumberStatusAction.bind(null, orgId, connection.id, true)} pendingText="מחברים…" srLabel={connection.name}>
                        חיבור מחדש
                      </ActionButton>
                    ) : null}
                    <ActionButton
                      action={deleteNumberAction.bind(null, orgId, connection.id)}
                      pendingText="מוחקים…"
                      variant="danger-ghost"
                      srLabel={connection.name}
                      confirm="למחוק את החיבור? הטוקן השמור יימחק. הודעות שכבר נקלטו נשארות ברשומות."
                      confirmLabel="מחיקת החיבור"
                    >
                      מחיקת החיבור
                    </ActionButton>
                  </div>
                </div>
              ) : null}
            </CardBody>
          </Card>
        );
      })}

      {/* WA-04 (owner (762) א): message templates; status is set by the server only */}
      {inPlan ? <CloudTemplatesCard orgId={orgId} templates={templates} editable={editable && isAdminRole(role)} /> : null}

      {/* WA-07 (owner (1025) א): the automatic reply outside working hours and its routing menu */}
      {inPlan || autoReply.enabled ? (
        <AutoReplyCard
          orgId={orgId}
          enabled={autoReply.enabled}
          text={autoReply.text}
          menu={autoReply.menu}
          teams={teams.map((team) => ({ id: team.id, name: team.name }))}
          members={members
            .filter((member) => member.status === "active" && member.role !== "viewer")
            .map((member) => ({ id: member.userId, name: member.name }))}
          editable={canWrite}
        />
      ) : null}

      {/* WA-06 (owner (751) א): the prepaid wallet that pays for messages the business sends; loaded on the plan screen */}
      {wallet && showWhatsAppWallet(wallet) ? <WhatsAppWalletCard wallet={wallet} id="whatsapp-wallet-cloud-title" planHref={inPlan ? paths.settingsPlan(orgId) : null} /> : null}
    </div>
  );
}
