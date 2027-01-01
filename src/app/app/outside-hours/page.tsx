import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Wordmark } from "@/components/wordmark";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { signInHoursLines } from "@/features/sign-in-hours/hours-text";
import { listBlockedByHours } from "@/features/sign-in-hours/queries";
import { APP_NAME } from "@/lib/app";
import { requireUser } from "@/lib/auth";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: `מחוץ לשעות הכניסה | ${APP_NAME}` };

type Props = { searchParams: Promise<{ org?: string }> };

// USR-15: a business closed to the person by its sign-in hours right now. The database already gives them no role there;
// this screen only says so, and which hours are allowed. Back inside the hours, the business opens as usual.
export default async function OutsideHoursPage({ searchParams }: Props) {
  await requireUser();
  const { org } = await searchParams;
  const blocked = await listBlockedByHours();
  const business = typeof org === "string" && isUuid(org) ? blocked.find((b) => b.id === org) : undefined;
  if (!business) {
    // inside the hours again (or not this person's business): the usual entry decides
    redirect(typeof org === "string" && isUuid(org) ? paths.org(org) : paths.home);
  }
  const lines = business.hours ? signInHoursLines(business.hours) : [];
  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-md px-5 pt-6 pb-16 sm:pt-12">
        <h1 className="text-2xl font-semibold">מחוץ לשעות הכניסה</h1>
        <p className="mt-2 text-md text-ink-soft">
          הכניסה ל-<bdi className="font-medium text-ink">{business.name}</bdi> מותרת רק בשעות שהעסק קבע. אפשר לחזור בשעות האלה, או לפנות
          לבעלי העסק או למנהל המערכת.
        </p>
        {lines.length > 0 ? (
          <div className="mt-5 rounded-lg border border-line p-4">
            <h2 className="text-md font-semibold">שעות הכניסה (שעון העסק)</h2>
            <ul className="mt-2 space-y-1 text-md text-ink-soft">
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="mt-6 text-md">
          <Link href={paths.home} className="text-accent underline underline-offset-4 hover:text-accent-strong">
            חזרה לבחירת עסק
          </Link>
        </p>
      </main>
    </div>
  );
}
