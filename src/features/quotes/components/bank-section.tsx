import type { CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";

import { BANK_HEADING, bankRows, type DocumentBank } from "../bank";

const BANK_ROW_KEYS: Record<string, string> = { בנק: "bank", סניף: "branch", "מספר חשבון": "account", "על שם": "accountName" };

/**
 * TAX-02: the business's bank details for a transfer on a customer page: a quote or an order confirmation (the details
 * stored on the document when it was sent or numbered) and, since BAL-04, the statement page (the business's current
 * details, read when the customer opens it). Nothing when there are none or the design hides them.
 */
export function BankSection({ bank, id, locale = "he" }: { bank: DocumentBank | null; id: string; locale?: CustomerLocale }) {
  if (!bank) return null;
  // HEB-07: an English page names the rows in English (the labels of bankRows are the Hebrew ones)
  const t = locale === "he" ? null : customerTexts(locale).doc;
  const label = (row: { label: string }) => (t ? (t.bankRow[BANK_ROW_KEYS[row.label]] ?? row.label) : row.label);
  return (
    <section aria-labelledby={id} className="space-y-1" data-print-keep="">
      <h2 id={id} className="text-sm font-semibold">
        {t ? t.bankTitle : BANK_HEADING}
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
        {bankRows(bank).map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-ink-soft">{label(row)}</dt>
            <dd>
              {row.number ? (
                <span dir="ltr" className="tabular-nums">
                  {row.value}
                </span>
              ) : (
                <bdi>{row.value}</bdi>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
