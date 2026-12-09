import { customerFormat, localeTag, typedDir, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";

import { type PublicDocument } from "../public";

/**
 * DOC-15: the body of the customer's document page: the dates, the allocation number, the pay state, the lines as recorded
 * (a table on a wide page and on paper, cards on a phone) and the totals. Only what public.document_public answered; the
 * page around it draws the family header and footer.
 */
export function DocumentView({ doc, locale = "he" }: { doc: Extract<PublicDocument, { kind: "document" }>; locale?: CustomerLocale }) {
  // HEB-07: the fixed words and formats in the customer's language (Hebrew = as before)
  const t = customerTexts(locale).document;
  const f = customerFormat(locale);
  const day = (iso: string | null) => (iso ? f.date(`${iso}T12:00:00Z`) : "");
  const quantityText = (q: number) => (Number.isInteger(q) ? String(q) : q.toLocaleString(localeTag(locale), { maximumFractionDigits: 3 }));
  const state = payStateWords(doc, t);
  const owes = (doc.payState === "unpaid" || doc.payState === "partial") && (doc.balanceAgorot ?? 0) > 0;
  return (
    <article aria-label={doc.title} className="space-y-5 rounded-lg border border-line bg-surface p-4 text-ink sm:p-6 print:border-0 print:p-0">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div className="flex gap-2">
          <dt className="text-ink-soft">{t.date}</dt>
          <dd>{day(doc.docDate)}</dd>
        </div>
        {doc.dueDate ? (
          <div className="flex gap-2">
            <dt className="text-ink-soft">{t.due}</dt>
            <dd>{day(doc.dueDate)}</dd>
          </div>
        ) : null}
        {doc.allocationNumber ? (
          <div className="flex gap-2">
            <dt className="text-ink-soft">{t.allocation}</dt>
            <dd dir="ltr" className="tabular-nums">
              {doc.allocationNumber}
            </dd>
          </div>
        ) : null}
        {state ? (
          <div className="flex gap-2">
            <dt className="text-ink-soft">{t.payState}</dt>
            <dd className={doc.overdueDays > 0 && owes ? "font-medium text-danger" : "font-medium"}>{state}</dd>
          </div>
        ) : null}
      </dl>

      {doc.lines.length > 0 ? (
        <section aria-labelledby="document-lines" className="space-y-2">
          <h2 id="document-lines" className="text-md font-semibold">
            {t.lines}
          </h2>
          <ul className="space-y-2 sm:hidden print:hidden">
            {doc.lines.map((line) => (
              <li key={line.key} className="space-y-1 rounded-md border border-line p-3 text-sm">
                <p dir={typedDir(locale)} className="font-medium break-words">{line.description}</p>
                <p className="flex flex-wrap justify-between gap-2 text-ink-soft">
                  <span>
                    {quantityText(line.quantity)} × {f.money(line.unitPriceAgorot)}
                    {line.discountAgorot > 0 ? t.discountInline(f.money(line.discountAgorot)) : ""}
                    {line.vatExempt ? ` · ${t.vatExempt}` : ""}
                  </span>
                  <span className="font-semibold text-ink tabular-nums">{f.money(line.totalAgorot)}</span>
                </p>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block print:block" role="region" aria-labelledby="document-lines" tabIndex={0}>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-line text-ink-soft">
                  <th scope="col" className="px-2 py-2 text-start font-medium">
                    {customerTexts(locale).doc.description}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-medium">
                    {customerTexts(locale).doc.quantity}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-medium">
                    {customerTexts(locale).doc.unitPrice}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-medium">
                    {customerTexts(locale).doc.discount}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-medium">
                    {t.total}
                  </th>
                </tr>
              </thead>
              <tbody>
                {doc.lines.map((line) => (
                  <tr key={line.key} className="border-b border-line">
                    <td dir={typedDir(locale)} className="px-2 py-2 break-words">
                      {line.description}
                      {line.vatExempt ? <span className="text-ink-soft"> ({t.vatExempt})</span> : null}
                    </td>
                    <td className="px-2 py-2 text-end tabular-nums">{quantityText(line.quantity)}</td>
                    <td className="px-2 py-2 text-end tabular-nums">{f.money(line.unitPriceAgorot)}</td>
                    <td className="px-2 py-2 text-end tabular-nums">{line.discountAgorot > 0 ? f.money(line.discountAgorot) : ""}</td>
                    <td className="px-2 py-2 text-end tabular-nums">{f.money(line.totalAgorot)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <dl className="ms-auto max-w-xs space-y-1 text-sm">
        {doc.netAgorot !== null && doc.vatAgorot !== null ? (
          <>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-soft">{t.beforeVat}</dt>
              <dd className="tabular-nums">{f.money(doc.netAgorot)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-soft">
                {t.vat}
                {doc.vatRateBp !== null ? ` (${f.rate(doc.vatRateBp)})` : ""}
              </dt>
              <dd className="tabular-nums">{f.money(doc.vatAgorot)}</dd>
            </div>
          </>
        ) : null}
        <div className="flex justify-between gap-4 border-t border-line pt-1 text-md font-semibold">
          <dt>{t.total}</dt>
          <dd className="tabular-nums">{f.money(doc.amountAgorot)}</dd>
        </div>
        {owes ? (
          <div className="flex justify-between gap-4 font-medium">
            <dt>{t.balance}</dt>
            <dd className="tabular-nums">{f.money(doc.balanceAgorot)}</dd>
          </div>
        ) : null}
      </dl>
    </article>
  );
}

/** The pay state as one line for the customer (= payStateText of ../public in Hebrew), or null. */
function payStateWords(doc: { payState: string | null; overdueDays: number }, t: ReturnType<typeof customerTexts>["document"]): string | null {
  switch (doc.payState) {
    case "paid":
    case "paid_on_issue":
      return t.paid;
    case "partial":
      return doc.overdueDays > 0 ? t.partialLate : t.partial;
    case "unpaid":
      return doc.overdueDays > 0 ? t.unpaidLate : t.unpaid;
    case "transferred":
      return t.transferred;
    default:
      return null;
  }
}
