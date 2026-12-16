import type { Metadata } from "next";
import Link from "next/link";

import { buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { BarList } from "@/components/ui/chart";
import { Input, Select } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { canDo } from "@/features/platform/labels";
import {
  daysBefore,
  keysByUse,
  PRODUCT_USAGE_BY_BUSINESS_RANGES,
  PRODUCT_USAGE_FIRST_DAY,
  PRODUCT_USAGE_GRAIN_LABELS,
  PRODUCT_USAGE_GRAINS,
  PRODUCT_USAGE_KEYS,
  PRODUCT_USAGE_LABELS,
  PRODUCT_USAGE_PAGE_SIZE,
  PRODUCT_USAGE_RANGES,
  type ProductUsage,
  type ProductUsageGrain,
  type ProductUsageKey,
} from "@/features/platform/product-usage";
import { getProductUsage, platformReady } from "@/features/platform/queries";
import { formatDate, formatNumber, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "שימוש במוצר" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// OPS-11 (owner (530) א): which capabilities businesses actually use, from daily counts per business kept in our own
// database. Nothing about a person or an end customer; businesses by id only. Every read is logged.
export default async function AdminUsagePage({ searchParams }: Props) {
  const me = await platformReady();
  if (!me) return null;
  if (!canDo(me.role, ["support", "readonly", "finance"])) {
    return (
      <>
        <PageHeader title="שימוש במוצר" />
        <p className="text-ink-soft">הדף הזה פתוח לבעל הפלטפורמה, לתמיכה, לכספים ולצפייה בלבד.</p>
      </>
    );
  }
  const params = await searchParams;
  const rangeParam = Number(firstParam(params.days));
  const days = (PRODUCT_USAGE_RANGES as readonly number[]).includes(rangeParam) ? rangeParam : 30;
  const grainParam = firstParam(params.grain);
  const grain: ProductUsageGrain = (PRODUCT_USAGE_GRAINS as readonly string[]).includes(grainParam ?? "")
    ? (grainParam as ProductUsageGrain)
    : days > 90 ? "month" : days > 30 ? "week" : "day";
  const orgParam = (firstParam(params.org) ?? "").trim().toLowerCase();
  const orgId = UUID.test(orgParam) ? orgParam : null;
  const keyParam = firstParam(params.key);
  const page = Math.max(1, Math.min(2_000, Number(firstParam(params.page)) || 1));

  const yesterday = daysBefore(zoneDate(new Date()), 1);
  // the database counts from 1 January 2026 on: a longer range starts there instead of being refused
  const wanted = daysBefore(yesterday, days - 1);
  const from = wanted < PRODUCT_USAGE_FIRST_DAY ? PRODUCT_USAGE_FIRST_DAY : wanted;
  const read = await getProductUsage({ from, to: yesterday, grain, orgId, offset: (page - 1) * PRODUCT_USAGE_PAGE_SIZE });

  const query = (extra: Record<string, string | number>) => {
    const q = new URLSearchParams({ days: String(days), grain, ...(orgId ? { org: orgId } : {}) });
    for (const [k, v] of Object.entries(extra)) q.set(k, String(v));
    return `${paths.adminUsage}?${q.toString()}`;
  };

  return (
    <>
      <PageHeader
        title="שימוש במוצר"
        description="אילו יכולות העסקים מפעילים: ספירות יומיות לכל עסק, נשמרות אצלנו במסד בלבד, בלי פרטים של אנשים או של לקוחות העסקים. נספר בלילה, עד אתמול."
      />
      <form method="get" action={paths.adminUsage} aria-label="סינון" className="mb-5 flex flex-wrap items-end gap-3">
        <label>
          <span className="mb-1.5 block text-sm font-medium">טווח</span>
          <Select name="days" defaultValue={String(days)} className="w-40">
            {PRODUCT_USAGE_RANGES.map((d) => (
              <option key={d} value={d}>
                {`${formatNumber(d)} ימים`}
              </option>
            ))}
          </Select>
        </label>
        <label>
          <span className="mb-1.5 block text-sm font-medium">לפי</span>
          <Select name="grain" defaultValue={grain} className="w-32">
            {PRODUCT_USAGE_GRAINS.map((g) => (
              <option key={g} value={g}>
                {PRODUCT_USAGE_GRAIN_LABELS[g]}
              </option>
            ))}
          </Select>
        </label>
        <label className="min-w-0 flex-1 sm:flex-none">
          <span className="mb-1.5 block text-sm font-medium">מזהה ארגון (לא חובה)</span>
          <Input name="org" dir="ltr" defaultValue={orgId ?? ""} autoComplete="off" className="w-full sm:w-80" />
        </label>
        <button type="submit" className={buttonClasses("secondary", "md")}>
          הצגה
        </button>
      </form>

      {read.ok ? (
        <UsageBody usage={read.usage} keyParam={keyParam} page={page} query={query} />
      ) : read.reason === "range" ? (
        <p className="text-ink-soft">אי אפשר להציג את הטווח או החלוקה האלה. אפשר לבחור טווח של עד 365 ימים, מ-1 בינואר 2026 ועד אתמול.</p>
      ) : (
        <p className="text-ink-soft">לא הצלחנו לקרוא את נתוני השימוש. נסו שוב בעוד רגע.</p>
      )}
    </>
  );
}

function UsageBody({
  usage,
  keyParam,
  page,
  query,
}: {
  usage: ProductUsage;
  keyParam: string | undefined;
  page: number;
  query: (extra: Record<string, string | number>) => string;
}) {
  const ordered = keysByUse(usage.totals);
  const used = ordered.filter((k) => (usage.totals[k]?.count ?? 0) > 0);
  const unused = ordered.filter((k) => (usage.totals[k]?.count ?? 0) === 0);
  const chosen: ProductUsageKey =
    keyParam && (PRODUCT_USAGE_KEYS as readonly string[]).includes(keyParam) ? (keyParam as ProductUsageKey) : (used[0] ?? PRODUCT_USAGE_KEYS[0]);
  const pages = Math.max(1, Math.ceil(usage.businessTotal / PRODUCT_USAGE_PAGE_SIZE));

  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-soft">
        {`${formatDate(usage.from)} עד ${formatDate(usage.to)}`}
        {usage.org ? " · ארגון אחד" : ""}
        {usage.countedThrough ? ` · כל הארגונים נספרו לפחות עד ${formatDate(usage.countedThrough)}` : ""}
        {usage.waiting > 0 ? ` · ${formatNumber(usage.waiting)} ארגונים עוד מחכים לספירה של אתמול` : ""}
        {usage.firstDay ? ` · הספירה הראשונה מ-${formatDate(usage.firstDay)}` : " · עוד לא נספר אף יום"}
      </p>

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card aria-labelledby="usage-businesses">
          <CardHeader
            id="usage-businesses"
            title={usage.org ? "שימוש לפי יכולת" : usage.byBusiness ? "כמה עסקים השתמשו בכל יכולת" : "שיא העסקים ביום אחד, לכל יכולת"}
          />
          <CardBody>
            {used.length === 0 ? (
              <p className="text-ink-soft">אין שימוש בטווח הזה.</p>
            ) : (
              <BarList
                label={usage.org ? "שימוש לפי יכולת" : "עסקים לפי יכולת"}
                items={used.map((k) => {
                  const t = usage.totals[k] ?? { count: 0, peak: 0, businesses: null };
                  const b = t.businesses ?? t.peak;
                  return usage.org
                    ? { key: k, label: PRODUCT_USAGE_LABELS[k], value: t.count, valueText: formatNumber(t.count) }
                    : { key: k, label: PRODUCT_USAGE_LABELS[k], value: b, valueText: `${formatNumber(b)} עסקים · ${formatNumber(t.count)}` };
                })}
              />
            )}
            {unused.length > 0 ? (
              <p className="mt-4 text-sm text-ink-soft">{`בלי שימוש בטווח: ${unused.map((k) => PRODUCT_USAGE_LABELS[k]).join(", ")}`}</p>
            ) : null}
          </CardBody>
        </Card>

        <Card aria-labelledby="usage-periods">
          <CardHeader id="usage-periods" title={`לאורך הזמן: ${PRODUCT_USAGE_LABELS[chosen]}`} />
          <CardBody className="space-y-4">
            {used.length > 1 ? (
              <nav aria-label="בחירת יכולת" className="flex flex-wrap gap-2">
                {used.map((k) => (
                  <Link
                    key={k}
                    href={query({ key: k })}
                    aria-current={k === chosen ? "true" : undefined}
                    className={buttonClasses(k === chosen ? "primary" : "ghost", "sm")}
                  >
                    {PRODUCT_USAGE_LABELS[k]}
                  </Link>
                ))}
              </nav>
            ) : null}
            {usage.periods.length === 0 ? (
              <p className="text-ink-soft">אין נתונים.</p>
            ) : (
              <div role="region" aria-label="לפי תקופה" tabIndex={0} className="overflow-x-auto">
                <table className="w-full text-md">
                  <thead>
                    <tr className="border-b border-line text-sm text-ink-soft">
                      {[
                        usage.grain === "day" ? "יום" : usage.grain === "week" ? "שבוע מיום" : "חודש",
                        "כמות",
                        ...(usage.org ? [] : [usage.grain === "day" ? "עסקים" : "שיא עסקים ביום"]),
                      ].map((h) => (
                        <th key={h} scope="col" className="px-3 py-2 text-start font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {usage.periods.map((p) => {
                      const c = usage.series[p]?.[chosen];
                      return (
                        <tr key={p}>
                          <th scope="row" className="px-3 py-2 text-start font-normal">
                            {formatDate(p)}
                          </th>
                          <td className="px-3 py-2 tabular-nums">{formatNumber(c?.count ?? 0)}</td>
                          {usage.org ? null : <td className="px-3 py-2 tabular-nums">{formatNumber(c?.peak ?? 0)}</td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      {usage.org || usage.snapshotComplete ? null : <p className="text-sm text-ink-soft">רשימת העסקים חלקית או ישנה</p>}

      {usage.org ? null : !usage.byBusiness ? (
        <p className="text-sm text-ink-soft">{`רשימת הארגונים ומספר העסקים לכל יכולת מוצגים לטווחים של ${PRODUCT_USAGE_BY_BUSINESS_RANGES.join(", ")} ימים, אחרי הספירה של הלילה.`}</p>
      ) : (
        <Card aria-labelledby="usage-orgs">
          <CardHeader id="usage-orgs" title={`ארגונים לפי כמות שימוש (${formatNumber(usage.businessTotal)})`} />
          {usage.businesses.length === 0 ? (
            <CardBody>
              <p className="text-ink-soft">אין ארגונים עם שימוש בטווח הזה.</p>
            </CardBody>
          ) : (
            <ul className="divide-y divide-line">
              {usage.businesses.map((b) => {
                const top = (Object.entries(b.counts) as [ProductUsageKey, number][]).sort((x, y) => y[1] - x[1]).slice(0, 3);
                return (
                  <li key={b.id} className="space-y-1 px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link href={paths.adminOrg(b.id)} dir="ltr" className="min-w-0 text-sm break-all underline underline-offset-4 hover:text-accent-strong">
                        {b.id}
                      </Link>
                      <span className="tabular-nums">{formatNumber(b.total)}</span>
                    </div>
                    <p className="text-sm text-ink-soft">{top.map(([k, n]) => `${PRODUCT_USAGE_LABELS[k]}: ${formatNumber(n)}`).join(" · ")}</p>
                    <Link href={query({ org: b.id })} className="text-sm text-accent-strong underline underline-offset-4">
                      השימוש של הארגון הזה
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {pages > 1 ? (
            <nav aria-label="דפים" className="flex items-center gap-2 border-t border-line px-4 py-3 text-sm sm:px-5">
              {page > 1 ? (
                <Link href={query({ page: page - 1 })} className={buttonClasses("ghost", "sm")}>
                  הקודם
                </Link>
              ) : null}
              <span>{`דף ${formatNumber(page)} מתוך ${formatNumber(pages)}`}</span>
              {usage.nextOffset !== null ? (
                <Link href={query({ page: page + 1 })} className={buttonClasses("ghost", "sm")}>
                  הבא
                </Link>
              ) : null}
            </nav>
          ) : null}
        </Card>
      )}
    </div>
  );
}
