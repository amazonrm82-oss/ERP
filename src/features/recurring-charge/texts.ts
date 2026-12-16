// SUB-06..09: the words of the automatic charge card (Hebrew, short and plain).

export const CHARGE_STATUS_LABELS: Record<string, string> = {
  pending: "ממתין לחיוב",
  paid: "חויב",
  failed: "נכשל",
  unrecorded: "לא ידוע",
  cancelled: "לא בוצע",
};

export const CHARGE_STATUS_TONE: Record<string, "neutral" | "success" | "warning" | "danger"> = {
  pending: "neutral",
  paid: "success",
  failed: "danger",
  unrecorded: "warning",
  cancelled: "neutral",
};

/**
 * SUB-08 (review 1, delta review 9): the cycles whose automatic tries a payment recorder may still stop after collecting by
 * hand: only while there is something to stop, a charge that waits, or a declined try whose failure is not handled yet (its
 * next try may still be opened); never a cycle already paid or stopped, nor one whose tries already ended.
 */
export function stoppableCycles(
  charges: readonly { cycleId: string; attempt: number; status: string; errorCode: string | null; runOn: string; failureHandled?: boolean }[],
): { cycleId: string; runOn: string }[] {
  const byCycle = new Map<string, typeof charges[number][]>();
  for (const c of charges) byCycle.set(c.cycleId, [...(byCycle.get(c.cycleId) ?? []), c]);
  const out: { cycleId: string; runOn: string }[] = [];
  for (const [cycleId, list] of byCycle) {
    if (list.some((c) => c.status === "paid" || c.errorCode === "collected_by_hand" || c.errorCode === "cycle_settled")) continue;
    const latest = list.reduce((a, b) => (b.attempt > a.attempt ? b : a));
    const retryOpen = latest.status === "failed" && latest.attempt < 4 && latest.failureHandled === false;
    if (list.some((c) => c.status === "pending") || retryOpen) {
      const first = list.reduce((a, b) => (b.attempt < a.attempt ? b : a));
      out.push({ cycleId, runOn: first.runOn });
    }
  }
  return out;
}

/** SUB-08: the try of a cycle's charge (1 = the cycle's charge; then the retries on days 1, 3 and 7). */
export function attemptText(attempt: number): string {
  if (attempt <= 1) return "חיוב המחזור";
  const day = [1, 3, 7][attempt - 2];
  return day === undefined ? `ניסיון ${attempt}` : `ניסיון חוזר (יום ${day})`;
}

/** SUB-07: the saved card for display only: its last four digits and expiry, never the card. */
export function cardText(last4: string | null, month: number | null, year: number | null): string | null {
  if (!last4 || !month || !year) return null;
  return `כרטיס שמסתיים ב-${last4}, בתוקף עד ${String(month).padStart(2, "0")}/${year}`;
}

/** The message to the customer with the provider's hosted page (copied, or sent through wa.me by the person). */
export function cardPageMessage(url: string): string {
  return `שלום, לחיוב החוזר צריך לשמור אמצעי תשלום. אפשר לעשות את זה בדף המאובטח של חברת הסליקה: ${url}`;
}
