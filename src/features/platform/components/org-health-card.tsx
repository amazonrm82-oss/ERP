import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { formatNumber } from "@/lib/format";

import { HEALTH_BAND_LABELS, HEALTH_BAND_TONES, HEALTH_REASON_LABELS, type OrgHealth } from "../health";

// TRU-05: the health score of one business on its platform card, with the counts it is made of. Counts only.
export function OrgHealthCard({ health }: { health: OrgHealth | null }) {
  return (
    <Card aria-labelledby="health">
      <CardHeader id="health" title="בריאות הארגון" />
      <CardBody className="space-y-3">
        {health ? (
          <>
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-xl font-semibold tabular-nums">{formatNumber(health.score)}</span>
              <span className="text-ink-soft">מתוך 100</span>
              <Badge tone={HEALTH_BAND_TONES[health.band]}>{HEALTH_BAND_LABELS[health.band]}</Badge>
              {health.weakening ? <Badge tone="danger">נחלש</Badge> : null}
            </p>
            {health.reasons.length > 0 ? (
              <ul className="list-inside list-disc text-md">
                {health.reasons.map((reason) => (
                  <li key={reason}>{HEALTH_REASON_LABELS[reason]}</li>
                ))}
              </ul>
            ) : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-md">
              <dt className="text-ink-soft">כניסות ב-30 יום</dt>
              <dd className="tabular-nums">
                {formatNumber(health.sign_ins)} (לפני כן: {formatNumber(health.sign_ins_prev)})
              </dd>
              <dt className="text-ink-soft">משתמשים פעילים ב-14 יום</dt>
              <dd className="tabular-nums">
                {formatNumber(health.active_users)} מתוך {formatNumber(health.members)}
              </dd>
              <dt className="text-ink-soft">לידים שנקלטו ב-30 יום</dt>
              <dd className="tabular-nums">
                {formatNumber(health.leads)} (לפני כן: {formatNumber(health.leads_prev)})
              </dd>
              <dt className="text-ink-soft">רשימת ההקמה</dt>
              <dd className="tabular-nums">
                {formatNumber(health.setup_done)} מתוך {formatNumber(health.setup_total)}
              </dd>
              <dt className="text-ink-soft">התחיל לעבוד</dt>
              <dd>{health.activated ? "כן" : "עדיין לא"}</dd>
            </dl>
            <p className="text-sm text-ink-soft">המערכת סופרת כל כניסה מיום שהספירה עלתה לאוויר, ולכן בחודשים הראשונים המספרים חלקיים. כניסה שייכת לאדם, ולכן מי שעובד בכמה ארגונים נספר בכל אחד מהם. לידים כוללים גם אנשי קשר שנוצרו מפנייה כשמודול הלידים כבוי; לידים מייבוא, לידים לדוגמה ולידים בסל המחזור לא נספרים.</p>
          </>
        ) : (
          <p className="text-ink-soft">לא הצלחנו לחשב את הציון.</p>
        )}
      </CardBody>
    </Card>
  );
}
