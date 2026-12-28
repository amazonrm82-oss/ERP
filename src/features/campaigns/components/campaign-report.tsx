import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { REFUSED } from "@/features/messaging/timeline-entry";
import { formatMoney } from "@/lib/format";

import { SKIP_REASON_LABELS, type CampaignReport } from "../model";

const refusalLabel = (code: string) => (REFUSED[code] ?? "לא נשלחה").replace(/^לא נשלחה: /, "").replace(/\.$/, "");

/** CMP-03: what happened to the campaign's messages, counts only. */
export function CampaignReportCard({ report, limited = false }: { report: CampaignReport; limited?: boolean }) {
  const c = report.counts;
  const rows: [string, string][] = [
    ["נמענים", String(c.recipients)],
    ["הוכנסו לתור", String(c.queued)],
    ["עדיין ממתינות לשליחה", String(c.waiting + c.pending)],
    ["נשלחו", String(c.sent)],
    ["נמסרו", String(c.delivered)],
    ["נפתחו", report.opened !== null ? String(report.opened) : "לא נמדד"],
    ["הקליקו", report.clicked !== null && report.clicksTracked ? String(report.clicked) : "לא נמדד"],
    ["ביקשו הסרה אחרי ההודעה", String(report.unsubscribed)],
    ["נכשלו", String(c.failed)],
    ["דולגו", String(c.skipped)],
    ["בוטלו", String(c.cancelled)],
    [`עסקאות שנסגרו בתוך ${report.attributionDays} ימים`, String(report.wonDeals)],
    ["הכנסה מיוחסת (לפני מע\"מ)", formatMoney(report.revenueAgorot)],
  ];
  const skipped = Object.entries(c.skippedBy);
  const refused = Object.entries(c.refusedBy);
  return (
    <Card aria-labelledby="campaign-report">
      <CardHeader id="campaign-report" title="דוח הקמפיין" />
      <CardBody className="space-y-4">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-md sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3 border-b border-line py-1">
              <dt className="text-ink-soft">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {skipped.length ? (
          <p className="text-sm text-ink-soft">
            סיבות דילוג: {skipped.map(([code, n]) => `${SKIP_REASON_LABELS[code] ?? SKIP_REASON_LABELS.other} (${n})`).join(", ")}
          </p>
        ) : null}
        {refused.length ? (
          <p className="text-sm text-ink-soft">סיבות שלא נשלחו: {refused.map(([code, n]) => `${refusalLabel(code)} (${n})`).join(", ")}</p>
        ) : null}
        {limited ? (
          <p className="text-sm text-ink-soft">
            ההסרות, העסקאות וההכנסה המיוחסת נספרות רק לנמענים שמותר לך לראות. בעלים ומנהלי מערכת רואים את כל הנמענים.
          </p>
        ) : null}
        <p className="text-sm text-ink-soft">
          פתיחות נספרות רק כשמעקב הפתיחות באימייל פעיל בעסק, והקלקות רק על קישורים שהעסק שמר ברשימת הקישורים הנספרים (הגדרות
          שליחת הודעות). הספירה היא רמז ולא הוכחה. ההכנסה המיוחסת היא סכום העסקאות שנסגרו כזכייה אצל נמענים בתוך חלון הייחוס, והדוח מראה רק
          את מה שמותר לך לראות.
        </p>
      </CardBody>
    </Card>
  );
}
