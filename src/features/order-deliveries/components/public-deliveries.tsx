import { customerFormat, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";
import type { PublicDelivery } from "@/features/orders/public";

/** ORD-07: the order's deliveries on the customer's page: number, status, carrier and tracking. */
export function PublicDeliveries({ deliveries, locale = "he" }: { deliveries: PublicDelivery[]; locale?: CustomerLocale }) {
  if (deliveries.length === 0) return null;
  const t = customerTexts(locale).orderDoc;
  const f = customerFormat(locale);
  return (
    <section aria-labelledby="order-deliveries" className="space-y-3 rounded-lg border border-line bg-surface p-4 sm:p-6">
      <h2 id="order-deliveries" className="text-lg font-semibold text-ink">
        {t.deliveriesTitle}
      </h2>
      <ul className="space-y-2 text-sm">
        {deliveries.map((d) => (
          <li key={d.key} className="space-y-0.5 rounded-md border border-line p-3">
            <p className="font-medium">
              {d.number ? t.deliveryNumber(d.number) : t.deliveriesTitle} · {t.deliveryStatus[d.status] ?? d.status}
            </p>
            {d.carrier ? <p className="text-ink-soft">{t.carrier(d.carrier)}</p> : null}
            {d.trackingNumber ? (
              <p className="text-ink-soft">
                <bdi dir="ltr">{t.tracking(d.trackingNumber)}</bdi>
              </p>
            ) : null}
            {d.shippedOn ? <p className="text-ink-soft">{t.shippedOn(f.date(`${d.shippedOn}T12:00:00Z`))}</p> : null}
            {d.deliveredOn ? <p className="text-ink-soft">{t.deliveredOn(f.date(`${d.deliveredOn}T12:00:00Z`))}</p> : null}
            {d.trackingUrl ? (
              <a href={d.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-accent-strong underline">
                {t.trackLink}
                <span className="sr-only">{t.trackNewWindow}</span>
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
