import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { formatDate, formatMoney } from "@/lib/format";

import { closeChargeAction, requestCardPageAction, setAutoChargeAction, stopCycleChargesAction } from "../actions";
import type { AutoChargeAccess, ChargeMethod, ChargeRow } from "../queries";
import { attemptText, cardText, CHARGE_STATUS_LABELS, CHARGE_STATUS_TONE, stoppableCycles } from "../texts";
import { CardPageShare } from "./auto-charge-share";

type Props = {
  orgId: string;
  billingId: string;
  billingActive: boolean;
  // a payment recorder of a writable business (the billing's own managers)
  canManage: boolean;
  access: AutoChargeAccess;
  method: ChargeMethod | null;
  charges: ChargeRow[];
  customerPhone: string | null;
};

/**
 * SUB-06..09: the billing's automatic charge. The customer saves a card on the clearing provider's own hosted page (SUB-07;
 * we keep the last four digits and the expiry for display only); each cycle is then charged by the worker, and the cycle's
 * document follows the payment. A declined charge is tried again on days 1, 3 and 7 (SUB-08); a charge in an unknown state
 * is closed by an owner or admin after checking at the provider.
 */
export function AutoChargeCard({ orgId, billingId, billingActive, canManage, access, method, charges, customerPhone }: Props) {
  if (!access.inPlan && !method && charges.length === 0) return null;
  const card = method ? cardText(method.last4, method.expMonth, method.expYear) : null;
  const unrecorded = charges.filter((c) => c.status === "unrecorded");
  const stoppable = canManage ? stoppableCycles(charges) : [];
  const mayAsk = canManage && access.inPlan && access.providerReady && billingActive;

  return (
    <Card className="mt-4">
      <CardHeader title="חיוב אוטומטי בכרטיס אשראי" action={method?.enabled ? <Badge tone="success">פעיל</Badge> : <Badge tone="neutral">כבוי</Badge>} />
      <CardBody className="space-y-3">
        <p className="text-sm text-ink-soft">
          הלקוח שומר כרטיס בדף המאובטח של חברת הסליקה, ובכל מחזור החיוב נעשה מעצמו. אחרי תשלום נרשם התשלום, ואם הוגדר מסמך למחזורים הוא מופק. אצלנו נשמרות רק 4 הספרות האחרונות והתוקף.
        </p>
        {!access.inPlan ? <p className="text-sm text-ink-soft">חיוב אוטומטי אינו כלול בחבילה הנוכחית.</p> : null}
        {access.inPlan && !access.providerReady ? <p className="text-sm text-ink-soft">אין כרגע ספק סליקה זמין לחיוב אוטומטי.</p> : null}
        <p className="text-sm">{card ?? "עוד אין כרטיס שמור."}</p>

        {method?.pageStatus === "pending" ? <p className="text-sm text-ink-soft">דף התשלום בהכנה אצל חברת הסליקה. רעננו את הדף בעוד כדקה.</p> : null}
        {method?.pageStatus === "failed" ? <p className="text-sm text-danger">חברת הסליקה לא יצרה את דף התשלום. נסו שוב.</p> : null}
        {method?.pageStatus === "ready" && method.pageUrl ? (
          <div className="space-y-2">
            <p className="text-sm">דף התשלום מוכן. שלחו אותו ללקוח:</p>
            <p className="break-all text-sm" dir="ltr">
              {method.pageUrl}
            </p>
            <CardPageShare url={method.pageUrl} phoneE164={customerPhone} />
          </div>
        ) : null}

        {canManage ? (
          <div className="flex flex-wrap gap-2">
            {mayAsk ? (
              <ConfirmButton
                variant="secondary"
                title="ליצור דף תשלום ללקוח?"
                description="חברת הסליקה תיצור דף מאובטח שבו הלקוח שומר כרטיס אשראי. כשהלקוח ישמור כרטיס, החיוב האוטומטי יופעל."
                confirmLabel="יצירת דף"
                action={() => requestCardPageAction(orgId, billingId)}
              >
                {card ? "שליחת דף לעדכון כרטיס" : "שליחת דף תשלום ללקוח"}
              </ConfirmButton>
            ) : null}
            {method?.enabled ? (
              <ConfirmButton
                variant="danger-ghost"
                title="לכבות את החיוב האוטומטי?"
                description="המחזורים הבאים לא יחויבו מעצמם. בכל מחזור תיווצר משימה לנציג, כמו בחיוב בלי כרטיס."
                confirmLabel="כיבוי"
                action={() => setAutoChargeAction(orgId, billingId, false)}
              >
                כיבוי החיוב האוטומטי
              </ConfirmButton>
            ) : card && access.inPlan ? (
              <ConfirmButton
                variant="secondary"
                title="להפעיל חיוב אוטומטי?"
                description="מהמחזור הבא הכרטיס השמור יחויב מעצמו בכל מחזור."
                confirmLabel="הפעלה"
                action={() => setAutoChargeAction(orgId, billingId, true)}
              >
                הפעלת החיוב האוטומטי
              </ConfirmButton>
            ) : null}
          </div>
        ) : null}

        {stoppable.length > 0 ? (
          <div className="rounded-md border border-line p-3">
            <p className="text-sm font-medium">מחזורים שעוד ינוסה לחייב</p>
            <p className="text-sm text-ink-soft">גובים מהלקוח בדרך אחרת? לפני הגבייה עצרו את הניסיונות, כדי שהכרטיס לא יחויב שוב.</p>
            <ul className="mt-2 space-y-2">
              {stoppable.map((s) => (
                <li key={s.cycleId} className="flex flex-wrap items-center gap-2 text-sm">
                  <span>מחזור מ-{formatDate(s.runOn)}</span>
                  <ConfirmButton
                    variant="secondary"
                    title="לעצור את ניסיונות החיוב של המחזור?"
                    description="הכרטיס לא יחויב שוב על המחזור הזה. רשמו את התשלום שגביתם ידנית."
                    confirmLabel="עצירה"
                    action={() => stopCycleChargesAction(orgId, billingId, s.cycleId)}
                  >
                    נגבה ידנית, לעצור ניסיונות
                  </ConfirmButton>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {unrecorded.length > 0 ? (
          <div className="rounded-md border border-line p-3">
            <p className="text-sm font-medium">חיובים במצב לא ידוע</p>
            <p className="text-sm text-ink-soft">
              ייתכן שהחיוב בוצע אצל חברת הסליקה ולא נרשם כאן. הוא לא ינוסה שוב. בדקו אצל חברת הסליקה וסגרו אותו.
              {access.canClose ? "" : " רק בעלים ומנהלי מערכת סוגרים חיוב כזה."}
            </p>
            <ul className="mt-2 space-y-2">
              {unrecorded.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span>
                    {formatDate(c.runOn)} · {formatMoney(c.amountAgorot)}
                    {c.providerReported === "charged" ? " · חברת הסליקה דיווחה שחויב" : c.providerReported === "declined" ? " · חברת הסליקה דיווחה שנדחה" : ""}
                  </span>
                  {access.canClose ? (
                    <>
                      <ConfirmButton
                        variant="secondary"
                        title="החיוב בוצע אצל חברת הסליקה?"
                        description="התשלום יירשם עכשיו על שמך, ואם הוגדר מסמך למחזורים הוא יופק."
                        confirmLabel="חויב"
                        action={() => closeChargeAction(orgId, billingId, c.id, "charged")}
                      >
                        חויב
                      </ConfirmButton>
                      <ConfirmButton
                        variant="secondary"
                        title="החיוב לא בוצע אצל חברת הסליקה?"
                        description="זה נחשב לחיוב שנכשל: ננסה שוב לפי הסדר, ולנציג תיווצר משימת גבייה."
                        confirmLabel="לא חויב"
                        action={() => closeChargeAction(orgId, billingId, c.id, "not_charged")}
                      >
                        לא חויב
                      </ConfirmButton>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {charges.length > 0 ? (
          <ul className="divide-y divide-line text-sm">
            {charges.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <span>
                  {formatDate(c.runOn)} · {attemptText(c.attempt)} · {formatMoney(c.amountAgorot)}
                  {c.closeOutcome ? " · נסגר ידנית" : ""}
                </span>
                <Badge tone={CHARGE_STATUS_TONE[c.status] ?? "neutral"}>{CHARGE_STATUS_LABELS[c.status] ?? c.status}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </CardBody>
    </Card>
  );
}
