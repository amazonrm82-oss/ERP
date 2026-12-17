import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { renewBccAddressAction } from "../actions";
import type { BccAddress } from "../queries";

type Props = { orgId: string; bcc: BccAddress; domain: string | null; ready: boolean; canWrite: boolean };

/**
 * EML-03: the person's own BCC address. A message they send from any mail program with this address in BCC is logged on the
 * timeline of the matching lead or contact they may edit, as an email they sent. Only mail sent from their own sign-in address,
 * and proven by the provider's DMARC verdict, is logged.
 */
export function BccAddressCard({ orgId, bcc, domain, ready, canWrite }: Props) {
  const address = "localPart" in bcc && domain ? `${bcc.localPart}@${domain}` : null;
  return (
    <Card aria-labelledby="account-bcc" className="lg:col-span-2">
      <CardHeader id="account-bcc" title="העתק סמוי לרישום אימיילים" />
      <CardBody className="space-y-3">
        <p className="text-md text-ink-soft">
          כששולחים אימייל ללקוח מכל תוכנת דואר, מוסיפים את הכתובת הזו בהעתק סמוי (BCC), והאימייל נרשם בציר הזמן של הליד או איש הקשר שהכתובת
          שלו מופיעה בנמענים. נרשם רק אימייל שנשלח מכתובת הכניסה שלכם למערכת ושספק הדואר שלכם אימת (SPF ו-DKIM), ורק ברשומות שאתם יכולים לערוך. קבצים מצורפים לא נשמרים.
        </p>
        {"refused" in bcc ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            {bcc.refused === "feature"
              ? "אימייל נכנס אינו כלול בחבילה הנוכחית."
              : bcc.refused === "member"
                ? "כתובת העתק סמוי ניתנת לחברי צוות פעילים שאינם בהרשאת צפייה בלבד."
                : "לא הצלחנו לטעון את הכתובת. נסו לרענן את הדף."}
          </p>
        ) : !ready || !address ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            קליטת אימייל עוד לא הופעלה במערכת. נעדכן כשאפשר יהיה להשתמש בכתובת.
          </p>
        ) : (
          <p dir="ltr" className="font-mono text-sm break-all select-all">
            {address}
          </p>
        )}
        {"localPart" in bcc && canWrite ? (
          <ActionButton
            action={renewBccAddressAction.bind(null, orgId)}
            pendingText="יוצרים כתובת…"
            confirm="ליצור כתובת חדשה? הכתובת הנוכחית תפסיק לקבל אימיילים מיד."
            confirmLabel="כתובת חדשה"
          >
            כתובת חדשה
          </ActionButton>
        ) : null}
      </CardBody>
    </Card>
  );
}
