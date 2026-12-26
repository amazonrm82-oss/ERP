import Link from "next/link";

import { formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

import { rateText, type ConsentAlerts } from "../model";

/**
 * CNS-11: the platform panel's alert: businesses whose unsubscribe or complaint rate in the last 30 days passed the bar
 * (counts only). Nothing shows while no business passes it.
 */
export function ConsentAlertsSection({ alerts }: { alerts: ConsentAlerts }) {
  if (alerts.businesses.length === 0) return null;
  const bar = alerts.thresholds;
  return (
    <section role="alert" aria-labelledby="consent-alerts" className="mb-5 rounded-lg border border-warning bg-warning-soft px-4 py-3 text-warning sm:px-5">
      <h2 id="consent-alerts" className="font-semibold">
        שיעור הסרות או תלונות חריג
      </h2>
      <p className="mt-1 text-sm">
        ב-{formatNumber(alerts.days)} הימים האחרונים: לפחות {formatNumber(bar.min_sent)} הודעות ו-{bar.unsubscribe_rate}% הסרות או {bar.complaint_rate}% תלונות,
        או {formatNumber(bar.min_complaints)} תלונות ומעלה.
      </p>
      <ul className="mt-2 space-y-1 text-md">
        {alerts.businesses.map((b) => (
          <li key={b.organization_id}>
            <Link href={paths.adminOrg(b.organization_id)} className="font-medium underline underline-offset-4">
              {b.name}
            </Link>
            <span>
              {" "}
              · נשלחו {formatNumber(b.sent)} · הסרות {formatNumber(b.unsubscribes)} ({rateText(b.unsubscribe_rate)}) · תלונות {formatNumber(b.complaints)} (
              {rateText(b.complaint_rate)}){b.held ? " · השליחה מושעית" : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
