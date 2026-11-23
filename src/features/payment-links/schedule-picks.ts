import { scheduleAmounts, type ScheduleStep } from "@/features/quotes/schedule";

// QUO-19: a deposit from the customer's quote page goes through a payment link (LNK-02, LNK-06). When the quote or order
// has a payment schedule (GAP-09, ORD-04), the new link's form offers each step's amount that still fits, and starts with
// the next step the links already made do not cover. The database still caps the links of a source at its total
// (`app.payment_links_check`); these picks are only a starting value.

export type SchedulePick = { key: string; label: string; amountAgorot: number };

export type SchedulePicks = {
  picks: SchedulePick[];
  // the amount the form starts with: the uncovered part of the next step, else what is left
  defaultAgorot: number | null;
};

/**
 * `askedAgorot` is what the source's pending and paid links already ask for, and `restAgorot` what a new link may still ask
 * (total less asked). A step is offered when its amount is above 0 and fits the rest; the steps are counted from the start,
 * so after a paid deposit the next suggestion is the second step.
 */
export function schedulePicks(
  totalAgorot: number,
  steps: readonly Pick<ScheduleStep, "id" | "name" | "percentBp">[],
  askedAgorot: number,
  restAgorot: number,
): SchedulePicks {
  if (steps.length === 0 || totalAgorot <= 0) return { picks: [], defaultAgorot: restAgorot > 0 ? restAgorot : null };
  const amounts = scheduleAmounts(
    totalAgorot,
    steps.map((s) => s.percentBp),
  );
  const picks: SchedulePick[] = [];
  let cumulative = 0;
  let next: number | null = null;
  steps.forEach((step, i) => {
    const amount = amounts[i];
    cumulative += amount;
    if (next === null && cumulative > askedAgorot) next = Math.min(cumulative - askedAgorot, restAgorot);
    if (amount > 0 && amount <= restAgorot) {
      const percent = step.percentBp % 100 === 0 ? String(step.percentBp / 100) : (step.percentBp / 100).toFixed(2);
      picks.push({ key: step.id, label: `${step.name} (${percent}%)`, amountAgorot: amount });
    }
  });
  const fallback = restAgorot > 0 ? restAgorot : null;
  return { picks, defaultAgorot: next !== null && next > 0 ? next : fallback };
}
