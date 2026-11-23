import { buttonClasses } from "@/components/ui/button";

/**
 * LNK-06 (owner (417) א): "לתשלום" on the customer's quote, order and statement pages, shown only when someone in the business
 * made a payment link for that document. It opens the provider's page in a new tab, sending nothing about this page along.
 */
export function PayButton({ url, what }: { url: string; what?: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={buttonClasses("primary", "sm", "print:hidden")}>
      לתשלום
      <span className="sr-only">
        {what ? ` של ${what}` : ""} (נפתח בחלון חדש, בדף של חברת הסליקה)
      </span>
    </a>
  );
}
