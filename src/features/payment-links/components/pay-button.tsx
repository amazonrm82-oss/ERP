import { buttonClasses } from "@/components/ui/button";
import type { CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";

/**
 * LNK-06 (owner (417) א): "לתשלום" on the customer's quote, order and statement pages, shown only when someone in the business
 * made a payment link for that document. It opens the provider's page in a new tab, sending nothing about this page along.
 */
export function PayButton({ url, what, locale = "he" }: { url: string; what?: string; locale?: CustomerLocale }) {
  const t = customerTexts(locale).common;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={buttonClasses("primary", "sm", "print:hidden")}>
      {t.pay}
      <span className="sr-only">
        {what ? t.payOf(what) : ""}{t.payNewWindow}
      </span>
    </a>
  );
}
