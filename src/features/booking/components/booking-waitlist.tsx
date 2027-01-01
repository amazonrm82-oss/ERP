"use client";

import Link from "next/link";

import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DialLink } from "@/features/do-not-call/components/dial-link";
import { recordPage } from "@/lib/record-types";

import { closeWaitlistEntryAction } from "../actions";
import type { WaitlistEntryItem } from "../queries";

/** "Tuesday, 29 December" of a local date (YYYY-MM-DD), without a time zone. */
function dayText(day: string): string {
  return new Intl.DateTimeFormat("he-IL", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

/**
 * CAL-16: who waits for a day of the user's booking pages (RLS: the pages they read). The page's managers mark an entry
 * as booked (a time was set for the person) or remove it. Nothing is sent to the customer: the business calls them.
 */
// doNotCall (CNS-12): the keys `lead:<id>` / `contact:<id>` whose phone is marked "אל תתקשר"
export function BookingWaitlist({ orgId, entries, editable, doNotCall = [] }: { orgId: string; entries: WaitlistEntryItem[]; editable: boolean; doNotCall?: string[] }) {
  return (
    <Card aria-labelledby="booking-waitlist-title" className="mt-4">
      <CardHeader id="booking-waitlist-title" title="רשימת המתנה" />
      <CardBody className="space-y-3 text-md">
        <p className="text-ink-soft">מי שלא מצא זמן מתאים וביקש לחכות ליום מסוים. כשמתפנה זמן, מתקשרים אליו וקובעים פגישה ביומן.</p>
        {entries.length === 0 ? (
          <p className="text-ink-soft">אין כרגע ממתינים.</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium">
                    {e.name ? (
                      <Link href={recordPage(e.kind, orgId, e.recordId)} className="text-accent underline underline-offset-4">
                        {e.name}
                      </Link>
                    ) : (
                      "רשומה שאין לך הרשאה לראות"
                    )}
                  </p>
                  <p className="text-sm text-ink-soft">
                    {dayText(e.wantedOn)}
                    {e.pageTitle ? ` · ${e.pageTitle}` : ""}
                    {e.phone ? (
                      <>
                        {" · "}
                        <DialLink
                          tel={`tel:${e.phone.replace(/[^\d+]/g, "")}`}
                          doNotCall={doNotCall.includes(`${e.kind}:${e.recordId}`)}
                          className="inline-flex items-center gap-1 text-accent underline underline-offset-4"
                        >
                          <span dir="ltr">{e.phone}</span>
                        </DialLink>
                      </>
                    ) : null}
                  </p>
                </div>
                {editable ? (
                  <div className="flex flex-wrap gap-2">
                    <ActionButton action={closeWaitlistEntryAction.bind(null, orgId, e.id, "booked")} pendingText="שומרים…">
                      נקבע תור
                    </ActionButton>
                    <ActionButton action={closeWaitlistEntryAction.bind(null, orgId, e.id, "removed")} pendingText="שומרים…" variant="ghost">
                      הסרה
                    </ActionButton>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
