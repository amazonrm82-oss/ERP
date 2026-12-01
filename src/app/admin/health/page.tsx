import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { HEALTH_BAND_LABELS, HEALTH_BAND_TONES as BAND_TONES, HEALTH_REASON_LABELS } from "@/features/platform/health";
import { ORG_STATUS_LABELS } from "@/features/platform/labels";
import { getHealthWatch, HEALTH_PAGE_SIZE, platformReady } from "@/features/platform/queries";
import { formatDate, formatNumber } from "@/lib/format";
import { buttonClasses } from "@/components/ui/button";
import { paths } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "בריאות ארגונים" };

// TRU-05: businesses whose health score is weak or that are weakening, for a proactive call. Counts only; nothing here
// is sent to the business.
type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function AdminHealthPage({ searchParams }: Props) {
  if (!(await platformReady())) return null;
  const page = Math.max(1, Math.min(10_000, Number(firstParam((await searchParams).page)) || 1));
  const watch = await getHealthWatch((page - 1) * HEALTH_PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(watch.summary.businesses / HEALTH_PAGE_SIZE));
  const { summary } = watch;
  const activeShare = summary.older60 === 0 ? null : Math.floor((summary.activeOlder60 / summary.older60) * 100);

  return (
    <>
      <PageHeader
        title="בריאות ארגונים"
        description="ציון 0 עד 100 מכניסות, לידים שנקלטו, משתמשים פעילים, רשימת ההקמה והתחלת העבודה. מחושב ממונים בלבד, בלי נתוני הלקוחות."
      />
      <div className="mb-5 grid gap-3 sm:grid-cols-2">
        <Stat label="ארגונים פעילים" value={formatNumber(summary.businesses)} />
        <Stat
          label="פעילים אחרי 60 יום"
          value={activeShare === null ? "—" : `${formatNumber(activeShare)}%`}
          hint={`${formatNumber(summary.activeOlder60)} מתוך ${formatNumber(summary.older60)}`}
        />
      </div>

      <Card aria-labelledby="health-list">
        <CardHeader id="health-list" title={`ארגונים שכדאי לפנות אליהם (${formatNumber(watch.rows.length)} מתוך ${formatNumber(watch.checked)} שנבדקו בדף הזה)`} />
        {watch.rows.length === 0 ? (
          <CardBody>
            <p className="text-ink-soft">אין בדף הזה ארגון חלש או נחלש.</p>
          </CardBody>
        ) : (
          <ul className="divide-y divide-line">
            {watch.rows.map((row) => (
              <li key={row.id} className="space-y-1.5 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link href={paths.adminOrg(row.id)} className="min-w-0 font-medium break-words underline underline-offset-4 hover:text-accent-strong">
                    {row.name}
                  </Link>
                  <div className="flex flex-wrap items-center gap-2">
                    {row.weakening ? <Badge tone="danger">נחלש</Badge> : null}
                    <Badge tone={BAND_TONES[row.band]}>
                      {formatNumber(row.score)} · {HEALTH_BAND_LABELS[row.band]}
                    </Badge>
                  </div>
                </div>
                <p className="text-sm text-ink-soft">
                  {ORG_STATUS_LABELS[row.status] ?? row.status} · הצטרף {formatDate(row.createdAt)} · {formatNumber(row.active_users)} מתוך{" "}
                  {formatNumber(row.members)} משתמשים פעילים · {formatNumber(row.sign_ins)} כניסות ו-{formatNumber(row.leads)} לידים ב-30 יום
                </p>
                {row.reasons.length > 0 ? (
                  <ul className="list-inside list-disc text-sm">
                    {row.reasons.map((reason) => (
                      <li key={reason}>{HEALTH_REASON_LABELS[reason]}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {pages > 1 ? (
        <nav aria-label="דפים" className="mt-4 flex items-center gap-2 text-sm">
          {page > 1 ? (
            <Link href={`${paths.adminHealth}?page=${page - 1}`} className={buttonClasses("ghost", "sm")}>
              הקודם
            </Link>
          ) : null}
          <span>
            דף {formatNumber(page)} מתוך {formatNumber(pages)}, {formatNumber(HEALTH_PAGE_SIZE)} ארגונים בכל דף, מהחדש לישן
          </span>
          {watch.nextOffset !== null ? (
            <Link href={`${paths.adminHealth}?page=${page + 1}`} className={buttonClasses("ghost", "sm")}>
              הבא
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-3">
      <p className="text-sm text-ink-soft">{label}</p>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
      {hint ? <p className="text-sm text-ink-soft">{hint}</p> : null}
    </div>
  );
}
