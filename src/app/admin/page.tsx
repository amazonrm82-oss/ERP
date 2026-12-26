import Link from "next/link";

import { Card, CardHeader } from "@/components/ui/card";
import { BarList } from "@/components/ui/chart";
import { PageHeader } from "@/components/ui/page-header";
import { ORG_STATUS_LABELS } from "@/features/platform/labels";
import { consentHealthWarnings, getConsentHealth, getMetaCostReview, getPlatformMetrics, platformReady } from "@/features/platform/queries";
import { MetaCostReminder } from "@/features/platform/components/meta-cost-reminder";
import { emailKeyRefusedText } from "@/features/platform/email-health";
import { getEmailHealth, getLandingMeasurement, getSupportRequestCounts } from "@/features/platform/support-queries";
import { LandingMeasurementCard } from "@/features/platform/components/landing-measurement-card";
import { ConsentAlertsSection } from "@/features/consent-report/components/consent-alerts-section";
import { getConsentAlerts } from "@/features/consent-report/queries";
import { paths } from "@/lib/paths";
import { formatMoney, formatNumber } from "@/lib/format";

type Obj = Record<string, unknown>;
const n = (value: unknown) => Number(value ?? 0) || 0;

export default async function AdminHomePage() {
  const me = await platformReady();
  if (!me) return null;
  const m = await getPlatformMetrics();
  // the consent alert is for the platform owner and support (the function refuses other roles)
  const warnings = me.role === "owner" || me.role === "support" ? consentHealthWarnings(await getConsentHealth()) : [];
  // ADM-05 (owner (48) ג): open support requests, for the platform owner and support only
  const support = me.role === "owner" || me.role === "support" ? await getSupportRequestCounts() : null;
  // EML-01 owner (7) ב: emails stopped because Resend refused our key (counts only)
  const emailWarning = me.role === "owner" || me.role === "support" ? emailKeyRefusedText(await getEmailHealth()) : null;
  // LND-14 (owner (388) א): the landing page's counters (owner, support and readonly staff; the function refuses finance)
  const landing = me.role === "owner" || me.role === "support" || me.role === "readonly" ? await getLandingMeasurement() : null;
  // CNS-11: abnormal unsubscribe or complaint rates (owner, support and readonly staff; the read is logged)
  const consentAlerts = me.role === "owner" || me.role === "support" || me.role === "readonly" ? await getConsentAlerts(30) : null;
  // backlog 24: the quarterly Meta cost reminder, for the platform owner and finance (the function refuses other roles)
  const metaCost = me.role === "owner" || me.role === "finance" ? await getMetaCostReview() : null;
  const conversion = (m.trial_conversion ?? {}) as Obj;
  const health = (m.health ?? {}) as Obj;
  const ended = n(conversion.ended);
  const activation = (m.activation ?? {}) as Obj;
  const medianHours = activation.median_hours == null ? null : n(activation.median_hours);
  const tiles = [
    { label: "הכנסה חודשית חוזרת (MRR)", value: formatMoney(n(m.mrr_agorot)), hint: "לפני מע\"מ, חבילות בתשלום במצב פעיל" },
    { label: "ארגונים משלמים", value: formatNumber(n(m.paying_orgs)), hint: m.arpa_agorot ? `הכנסה ממוצעת לארגון: ${formatMoney(n(m.arpa_agorot))}` : undefined },
    { label: "המרה מניסיון לתשלום", value: ended ? `${Math.round((n(conversion.paying) / ended) * 100)}%` : "—", hint: `${formatNumber(n(conversion.paying))} מתוך ${formatNumber(ended)} שהניסיון שלהם נגמר` },
    { label: "ארגונים", value: formatNumber(n(m.orgs_total)), hint: `${formatNumber(n(m.cancelled_30d))} בוטלו ב-30 הימים האחרונים` },
    { label: "משתמשים פעילים", value: `${formatNumber(n(m.active_users_1d))} ביום · ${formatNumber(n(m.active_users_30d))} בחודש`, hint: `${formatNumber(n(m.users_total))} משתמשים רשומים` },
    {
      label: "ארגונים שהתחילו לעבוד",
      value: `${formatNumber(n(activation.activated))} מתוך ${formatNumber(n(m.orgs_total))}`,
      hint: `ליד אמיתי ראשון שקיבל מענה בתוך 24 שעות${medianHours == null ? "" : ` · חציון מההרשמה: ${formatNumber(medianHours)} שעות`}`,
    },
    { label: "ארגונים בסיכון נטישה", value: formatNumber(n(m.quiet_orgs)), hint: "אף משתמש לא נכנס 14 יום" },
  ];
  const byStatus = (m.by_status ?? {}) as Obj;
  const byPlan = (m.by_plan ?? {}) as Obj;
  const newByMonth = (m.new_by_month ?? []) as Array<{ month: string; n: number }>;

  return (
    <>
      <PageHeader title="מדדים" description="נתוני חשבון ושימוש בלבד. נתוני לקוחות לא מוצגים כאן." />
      {warnings.length > 0 ? (
        <section role="alert" aria-labelledby="consent-health" className="mb-5 rounded-lg border border-warning bg-warning-soft px-4 py-3 text-warning sm:px-5">
          <h2 id="consent-health" className="font-semibold">
            הסכמות ומחיקות: נדרש טיפול
          </h2>
          <ul className="mt-1 list-disc ps-5 text-md">
            {warnings.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {consentAlerts ? <ConsentAlertsSection alerts={consentAlerts} /> : null}
      <MetaCostReminder review={metaCost} />
      {emailWarning ? (
        <section role="alert" aria-labelledby="email-health" className="mb-5 rounded-lg border border-warning bg-warning-soft px-4 py-3 text-warning sm:px-5">
          <h2 id="email-health" className="font-semibold">
            שליחת מיילים נעצרה
          </h2>
          <p className="mt-1 text-md">{emailWarning}</p>
        </section>
      ) : null}
      {support ? (
        <p className="mb-5 rounded-lg border border-line bg-surface px-4 py-3 text-md sm:px-5">
          <Link href={paths.adminSupport} className="font-medium text-accent-strong underline underline-offset-4">
            פניות תמיכה פתוחות: <span className="tabular-nums">{formatNumber(support.open)}</span>
          </Link>
          <span className="text-ink-soft"> · בטיפול: <span className="tabular-nums">{formatNumber(support.inProgress)}</span></span>
        </p>
      ) : null}
      <dl className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border border-line bg-surface p-4">
            <dt className="text-sm text-ink-soft">{t.label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{t.value}</dd>
            {t.hint ? <dd className="mt-0.5 text-sm text-ink-soft">{t.hint}</dd> : null}
          </div>
        ))}
      </dl>
      <div className="grid items-start gap-5 lg:grid-cols-3">
        <Card aria-labelledby="by-status">
          <CardHeader id="by-status" title="לפי מצב" />
          <ul className="divide-y divide-line">
            {Object.entries(byStatus).map(([status, count]) => (
              <li key={status} className="flex justify-between px-4 py-2.5 sm:px-5">
                <span>{ORG_STATUS_LABELS[status] ?? status}</span>
                <span className="tabular-nums">{formatNumber(n(count))}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card aria-labelledby="by-plan">
          <CardHeader id="by-plan" title="לפי חבילה" />
          <ul className="divide-y divide-line">
            {Object.entries(byPlan).map(([plan, count]) => (
              <li key={plan} className="flex justify-between px-4 py-2.5 sm:px-5">
                <span dir="ltr">{plan}</span>
                <span className="tabular-nums">{formatNumber(n(count))}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card aria-labelledby="new-orgs">
          <CardHeader id="new-orgs" title="ארגונים חדשים לפי חודש" />
          <BarList
            label="ארגונים חדשים לפי חודש"
            className="px-4 py-3 sm:px-5"
            items={newByMonth.map((r) => ({ key: r.month, label: <span dir="ltr">{r.month}</span>, value: n(r.n), valueText: formatNumber(n(r.n)) }))}
          />
        </Card>
      </div>
      {landing ? <LandingMeasurementCard data={landing} /> : null}
      <Card aria-labelledby="health" className="mt-5">
        <CardHeader id="health" title="בריאות המערכת" />
        <dl className="grid gap-3 p-4 sm:grid-cols-3 sm:p-5">
          {[
            ["אירועים שמחכים למנוע האוטומציות", health.outbox_backlog],
            ["הרצות אוטומציה שנכשלו ב-24 שעות", health.automation_failures_24h],
            ["התראות שמחכות לדחיפה לנייד", health.push_pending],
          ].map(([label, value]) => (
            <div key={label as string}>
              <dt className="text-sm text-ink-soft">{label as string}</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatNumber(n(value))}</dd>
            </div>
          ))}
        </dl>
      </Card>
    </>
  );
}
