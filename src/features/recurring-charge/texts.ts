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
