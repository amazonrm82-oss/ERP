import Link from "next/link";

import { paths } from "@/lib/paths";

import { markMetaCostCheckedAction } from "../actions";
import { META_COST_REMINDER_TEXT, quarterLabel, type MetaCostReview } from "../meta-cost";
import { PlatformForm } from "./platform-form";

/**
 * Backlog 24: from the first day of each quarter, until someone marks it, the platform owner and finance see a reminder
 * to re-check Meta's WhatsApp cost. `onCosts` = shown on the costs page itself (no link to it).
 */
export function MetaCostReminder({ review, onCosts = false }: { review: MetaCostReview | null; onCosts?: boolean }) {
  if (!review || review.checked) return null;
  return (
    <section aria-labelledby="meta-cost-reminder" className="mb-5 rounded-lg border border-warning bg-warning-soft px-4 py-3 text-warning sm:px-5">
      <h2 id="meta-cost-reminder" className="font-semibold">
        {`בדיקה רבעונית: עלות WhatsApp של Meta (${quarterLabel(review.quarter)})`}
      </h2>
      <p className="mt-1 text-md">{META_COST_REMINDER_TEXT}</p>
      {onCosts ? null : (
        <p className="mt-1 text-md">
          <Link href={`${paths.adminCosts}#whatsapp-prices`} className="font-medium underline underline-offset-4">
            למחירי ארנק WhatsApp
          </Link>
        </p>
      )}
      <PlatformForm action={markMetaCostCheckedAction.bind(null, review.quarter)} submitLabel="בדקתי את העלות" className="mt-3 space-y-2">
        {null}
      </PlatformForm>
    </section>
  );
}
