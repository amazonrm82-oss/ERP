import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";

import { pickCampaignAbWinnerAction } from "../actions";
import type { CampaignAbStatus } from "../model";

const VARIANT_LABELS = { a: "נושא התבנית (A)", b: "הנושא הנוסף (B)" } as const;

/** CMP-05: the subject test's state, the counts per variant, and the owner's pick while a winner is awaited. */
export function CampaignAbCard({ orgId, campaignId, status, canPick }: { orgId: string; campaignId: string; status: CampaignAbStatus; canPick: boolean }) {
  return (
    <Card aria-labelledby="campaign-ab">
      <CardHeader id="campaign-ab" title="בדיקת נושא (A/B)" />
      <CardBody className="space-y-3">
        <p className="text-md">
          {status.winner
            ? `נבחר: ${VARIANT_LABELS[status.winner]}${status.how === "opens" ? " לפי פתיחות" : " על ידי בעלים או מנהל מערכת"}${status.decidedAt ? `, ${formatDateTime(status.decidedAt)}` : ""}.`
            : status.startedAt
              ? `הבדיקה נשלחה ל-${status.share}% מהנמענים. שאר הנמענים מחכים לנושא שיזכה.`
              : `הבדיקה תישלח ל-${status.share}% מהנמענים כשהשליחה תתחיל.`}
        </p>
        {status.nothingSent ? (
          <p className="text-sm text-ink-soft">
            זמן ההמתנה עבר ואף הודעה של הבדיקה לא נשלחה, לכן הזוכה לא ייבחר אוטומטית. בחרו אותו כאן.
          </p>
        ) : status.waiting && status.decideFrom ? (
          <p className="text-sm text-ink-soft">
            מ-{formatDateTime(status.decideFrom)} הזוכה נבחר לפי פתיחות, כשספירת פתיחות פועלת בעסק ויש הבדל ביניהם. אחרת בחרו אותו כאן.
          </p>
        ) : status.waiting ? (
          <p className="text-sm text-ink-soft">שעות ההמתנה נספרות מההודעה הראשונה של הבדיקה שנשלחה בפועל.</p>
        ) : null}
        <table className="w-full text-sm">
          <thead>
            <tr className="text-start text-ink-soft">
              <th className="py-1 text-start font-medium">נושא</th>
              <th className="py-1 text-start font-medium">בתור</th>
              <th className="py-1 text-start font-medium">נשלחו</th>
              <th className="py-1 text-start font-medium">נפתחו</th>
              <th className="py-1 text-start font-medium">הקליקו</th>
            </tr>
          </thead>
          <tbody>
            {(["a", "b"] as const).map((v) => (
              <tr key={v} className="border-t border-line">
                <td className="py-1">{VARIANT_LABELS[v]}</td>
                <td className="py-1">{status.counts[v].queued}</td>
                <td className="py-1">{status.counts[v].sent}</td>
                <td className="py-1">{status.counts[v].opened}</td>
                <td className="py-1">{status.counts[v].clicked}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {status.waiting && canPick ? (
          <div className="flex flex-wrap gap-2">
            {(["a", "b"] as const).map((v) => (
              <ActionButton
                key={v}
                action={pickCampaignAbWinnerAction.bind(null, orgId, campaignId, v)}
                pendingText="בוחרים…"
                confirm={`לשלוח לשאר הנמענים את ${VARIANT_LABELS[v]}?`}
                confirmLabel="בחירה ושליחה"
              >
                {`בחירת ${VARIANT_LABELS[v]}`}
              </ActionButton>
            ))}
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
