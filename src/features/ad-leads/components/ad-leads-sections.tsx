import { ActionButton } from "@/components/action-button";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConnectGoogleLeadsForm, ReplaceGoogleKeyForm } from "@/features/google-ads-leads/components/google-leads-forms";
import { googleLeadsEnabled } from "@/features/google-ads-leads/enabled";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { deleteConnectionAction, setConnectionStatusAction } from "@/features/meta-leads/actions";
import { ConnectTiktokForm, ReplaceTiktokTokenForm } from "@/features/tiktok-leads/components/tiktok-forms";
import { tiktokLeadsProvider } from "@/features/tiktok-leads/provider/select";

import type { AdLeadConnection } from "../queries";

type Props = {
  orgId: string;
  connections: AdLeadConnection[];
  inPlan: boolean;
  canWrite: boolean;
  when: Intl.DateTimeFormat;
};

const STATUS: Record<AdLeadConnection["status"], { label: string; tone: BadgeTone }> = {
  connected: { label: "מחובר", tone: "success" },
  pending: { label: "ממתין למפתח", tone: "neutral" },
  disconnected: { label: "מנותק", tone: "neutral" },
  error: { label: "הפלטפורמה לא מקבלת את הטוקן", tone: "danger" },
};

const PLAN_LINE =
  "קבלת לידים מפלטפורמות פרסום אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.";

/**
 * CAP-13 (owner (818) א): the Google Ads and TikTok parts of "לידים מפלטפורמות פרסום". Owners and admins only (the page
 * checks the role first). Google: the address and a key our server makes, shown once. TikTok: the advertiser id and its
 * access token, stored encrypted (INT-02). Plan key `meta_leads` for both (lead's choice).
 */
export function AdLeadsSections({ orgId, connections, inPlan, canWrite, when }: Props) {
  const google = connections.filter((c) => c.provider === "google_ads_leads");
  const tiktok = connections.filter((c) => c.provider === "tiktok_leads");
  const keyReady = currentSecretKey() !== null;
  const googleOn = googleLeadsEnabled();
  const tiktokReady = keyReady && tiktokLeadsProvider() !== null;
  const editable = canWrite && inPlan;
  return (
    <>
      <Card aria-labelledby="gl-title">
        <CardHeader id="gl-title" title="Google Ads" action={googleOn ? undefined : <Badge tone="neutral">בקרוב</Badge>} />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            מי שממלא טופס לידים במודעה של Google Ads נכנס למערכת כליד, עם המקור &quot;Google Ads&quot; ומזהי הקמפיין. Google שולחת כל ליד
            לכתובת קבועה של העסק, עם מפתח שרק אתם ו-Google יודעים; ליד בלי המפתח הנכון לא נקלט.
          </p>
          {google.length === 0 ? (
            !googleOn ? (
              <Line text="בקרוב: החיבור ל-Google Ads עדיין לא זמין. נעדכן כשיהיה אפשר להתחבר." />
            ) : !inPlan ? (
              <Line text={PLAN_LINE} />
            ) : !keyReady ? (
              <Line text="החיבור ל-Google Ads עוד לא הופעל במערכת. נעדכן כשיהיה אפשר להתחבר." />
            ) : !canWrite ? (
              <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר להתחבר עכשיו.</p>
            ) : (
              <ConnectGoogleLeadsForm orgId={orgId} />
            )
          ) : null}
          {google.map((connection) => (
            <ConnectionPart key={connection.id} orgId={orgId} connection={connection} canWrite={canWrite} when={when}>
              {editable && keyReady && googleOn ? <ReplaceGoogleKeyForm orgId={orgId} integrationId={connection.id} /> : null}
            </ConnectionPart>
          ))}
        </CardBody>
      </Card>

      <Card aria-labelledby="tt-title">
        <CardHeader id="tt-title" title="TikTok" />
        <CardBody className="space-y-4">
          <p className="text-md text-ink-soft">
            מי שממלא טופס לידים במודעה של TikTok נכנס למערכת כליד, עם המקור &quot;TikTok&quot; ושם הקמפיין. ליד שהגיע בזמן תקלה נמשך שוב
            אוטומטית.
          </p>
          {tiktok.length === 0 ? (
            !inPlan ? (
              <Line text={PLAN_LINE} />
            ) : !tiktokReady ? (
              <Line text="החיבור ל-TikTok עוד לא הופעל במערכת. אפשר לראות את ההגדרות, ונעדכן כשיהיה אפשר לחבר חשבון." />
            ) : !canWrite ? (
              <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לחבר חשבון עכשיו.</p>
            ) : (
              <ConnectTiktokForm orgId={orgId} />
            )
          ) : null}
          {tiktok.map((connection) => (
            <ConnectionPart key={connection.id} orgId={orgId} connection={connection} canWrite={canWrite} when={when}>
              {editable && tiktokReady ? <ReplaceTiktokTokenForm orgId={orgId} integrationId={connection.id} /> : null}
            </ConnectionPart>
          ))}
        </CardBody>
      </Card>
    </>
  );
}

function Line({ text }: { text: string }) {
  return (
    <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
      {text}
    </p>
  );
}

function ConnectionPart({
  orgId,
  connection,
  canWrite,
  when,
  children,
}: {
  orgId: string;
  connection: AdLeadConnection;
  canWrite: boolean;
  when: Intl.DateTimeFormat;
  children: React.ReactNode;
}) {
  const status = STATUS[connection.status];
  const google = connection.provider === "google_ads_leads";
  const counts = connection.counts;
  return (
    <section aria-label={connection.name} className="space-y-4 rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center gap-2 text-md">
        <span className="font-medium">{connection.name}</span>
        <Badge tone={status.tone}>{status.label}</Badge>
        {connection.verifiedAt ? <Badge tone="success">מאומת</Badge> : null}
        {google ? null : (
          <span className="text-sm text-ink-soft">
            מזהה המפרסם: <span dir="ltr">{connection.externalId}</span>
          </span>
        )}
      </div>
      {counts === null ? (
        <p className="text-sm text-ink-soft">
          {connection.status === "error"
            ? "לא הצלחנו לקלוט ממנו ליד. אם החשבון שלכם, החליפו את הטוקן בטוקן של החשבון."
            : "ממתין לליד הראשון. כשליד ייקלט, החיבור יאומת והספירות יופיעו כאן."}
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-ink-soft">נקלטו (30 יום)</dt>
            <dd className="text-md font-medium">{counts.done}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">{google ? "ממתינים לשליחה חוזרת" : "ממתינים למשיכה"}</dt>
            <dd className="text-md font-medium">{counts.pending}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">לא נקלטו (30 יום)</dt>
            <dd className="text-md font-medium">{counts.givenUp + counts.refused}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">ליד אחרון הגיע</dt>
            <dd className="text-md font-medium">{counts.lastReceivedAt ? when.format(new Date(counts.lastReceivedAt)) : "עוד לא"}</dd>
          </div>
        </dl>
      )}
      {canWrite ? (
        <div className="space-y-3">
          {children}
          <div className="flex flex-wrap gap-2">
            {connection.status === "connected" || connection.status === "error" ? (
              <ActionButton
                action={setConnectionStatusAction.bind(null, orgId, connection.id, false)}
                pendingText="מנתקים…"
                srLabel={connection.name}
                confirm="לנתק את החיבור? לידים חדשים לא ייכנסו למערכת עד שתחברו אותו שוב."
                confirmLabel="ניתוק"
              >
                ניתוק
              </ActionButton>
            ) : connection.status === "disconnected" && connection.secretSetAt ? (
              <ActionButton action={setConnectionStatusAction.bind(null, orgId, connection.id, true)} pendingText="מחברים…" srLabel={connection.name}>
                חיבור מחדש
              </ActionButton>
            ) : null}
            <ActionButton
              action={deleteConnectionAction.bind(null, orgId, connection.id)}
              pendingText="מוחקים…"
              variant="danger-ghost"
              srLabel={connection.name}
              confirm="למחוק את החיבור? המפתח או הטוקן השמור יימחק. לידים שכבר נקלטו נשארים."
              confirmLabel="מחיקת החיבור"
            >
              מחיקת החיבור
            </ActionButton>
          </div>
        </div>
      ) : null}
    </section>
  );
}
