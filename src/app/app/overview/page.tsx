import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BackIcon } from "@/components/ui/icons";
import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { requireAgreement } from "@/features/legal/queries";
import {
  mapLimited,
  MONEY_PART_TEXT,
  OVERVIEW_CONCURRENCY,
  OVERVIEW_ROLE_LABELS,
  overviewBusinesses,
  overviewOffered,
  overviewParts,
  type OrgSummary,
} from "@/features/multi-business/model";
import { businessesOverviewPath } from "@/features/multi-business/paths";
import { getOrgSummary } from "@/features/multi-business/queries";
import { listMyOrganizations } from "@/features/onboarding/queries";
import { listClosedOrganizations } from "@/features/shell/queries";
import { APP_NAME } from "@/lib/app";
import { requireUser } from "@/lib/auth";
import { formatMoney, formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: `כל העסקים שלי | ${APP_NAME}` };

const NOT_READ = "לא נטען";

function SummaryCard({ summary }: { summary: OrgSummary }) {
  const { orgId, name, role, unread, tasks, money } = summary;
  const parts = overviewParts(role);
  return (
    <li className="rounded-lg border border-line bg-surface p-4">
      <h2 className="truncate text-lg font-semibold">
        <Link href={paths.org(orgId)} className="hover:underline hover:underline-offset-4">
          {name}
        </Link>
      </h2>
      <p className="text-sm text-ink-soft">{OVERVIEW_ROLE_LABELS[role] ?? role}</p>
      <dl className="mt-3 grid gap-3 text-md sm:grid-cols-3">
        <div>
          <dt className="text-sm text-ink-soft">התראות שלא נקראו</dt>
          <dd className="tabular-nums">
            {unread === null ? (
              NOT_READ
            ) : (
              <Link href={paths.notifications(orgId)} className="text-accent underline underline-offset-4 hover:text-accent-strong">
                {formatNumber(unread)}
              </Link>
            )}
          </dd>
        </div>
        {parts.tasks ? (
          <div>
            <dt className="text-sm text-ink-soft">המשימות שלי להיום</dt>
            <dd className="tabular-nums">
              {tasks === null ? (
                NOT_READ
              ) : (
                <Link href={paths.tasks(orgId)} className="text-accent underline underline-offset-4 hover:text-accent-strong">
                  {formatNumber(tasks.due)}
                  {tasks.overdue > 0 ? ` (${formatNumber(tasks.overdue)} באיחור)` : ""}
                </Link>
              )}
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="text-sm text-ink-soft">{parts.moneyOwner === "me" ? "כסף שמחכה אצלי" : "כסף שמחכה"}</dt>
          <dd className="tabular-nums">
            {money === null ? (
              NOT_READ
            ) : (
              <Link href={paths.moneyWaiting(orgId, parts.moneyOwner)} className="text-accent underline underline-offset-4 hover:text-accent-strong">
                {money.total !== null
                  ? formatMoney(money.total)
                  : money.parts.map((p) => `${MONEY_PART_TEXT[p.part]}: ${formatMoney(p.amount)}`).join(" · ")}
              </Link>
            )}
            {money && money.total !== null && money.parts.length > 1 ? (
              <span className="block text-sm text-ink-soft">
                {money.parts.map((p) => `${MONEY_PART_TEXT[p.part]} ${formatMoney(p.amount)}${p.mark ? ` (${p.mark})` : ""}`).join(" · ")}
              </span>
            ) : null}
          </dd>
        </div>
      </dl>
    </li>
  );
}

// CHN-06: a person in several businesses (owner (951) ב: every business they are a member of) sees the notices, tasks and
// money waiting of each one on its own card. Every card is read with the person's own session in that business (its own
// RLS, rights and role), one business at a time; nothing is added up across businesses.
export default async function BusinessesOverviewPage() {
  const user = await requireUser();
  await requireAgreement(businessesOverviewPath);
  const [organizations, closed] = await Promise.all([listMyOrganizations(user.id), listClosedOrganizations()]);
  const closedIds = closed.map((c) => c.id);
  if (!overviewOffered(organizations, closedIds)) redirect(paths.home);
  const businesses = overviewBusinesses(organizations, closedIds);
  // at most 4 businesses at a time: each card runs the money waiting report
  const summaries = await mapLimited(businesses, OVERVIEW_CONCURRENCY, (org) => getOrgSummary(org.id, org.name, org.role, user.id));

  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-3xl px-5 pt-6 pb-16 sm:pt-10">
        <p className="mb-3 text-md">
          <Link href={paths.home} className="inline-flex items-center gap-1 text-accent underline underline-offset-4 hover:text-accent-strong">
            <BackIcon className="size-4" />
            בחירת עסק
          </Link>
        </p>
        <h1 className="text-2xl font-semibold">כל העסקים שלי</h1>
        <p className="mt-1 mb-6 text-ink-soft">
          כל עסק מוצג בנפרד, רק לפי מה שהתפקיד שלכם בו מאפשר לראות. הסכומים לא מחוברים בין העסקים.
        </p>
        <ul className="space-y-4">
          {summaries.map((summary) => (
            <SummaryCard key={summary.orgId} summary={summary} />
          ))}
        </ul>
      </main>
    </div>
  );
}
