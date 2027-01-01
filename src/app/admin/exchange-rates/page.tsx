import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-picker";
import { SelectField, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { DEAL_CURRENCY_LABELS, DEAL_FOREIGN_CURRENCIES, formatRate } from "@/features/deal-currency/currencies";
import { fetchExchangeRatesAction, setExchangeRateAction } from "@/features/exchange-rates/actions";
import { exchangeRateProvider } from "@/features/exchange-rates/providers/select";
import { listExchangeRates } from "@/features/exchange-rates/queries";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { platformReady } from "@/features/platform/queries";
import { formatDate, zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "שערי מטבע" };

// DEAL-12 (owner's answer (1146) א): the representative rates a deal in a foreign currency is worked out in shekels at.
// Every platform role sees them; only the platform owner writes one (public.platform_set_exchange_rate, logged).
export default async function AdminExchangeRatesPage() {
  const me = await platformReady();
  if (!me) return null;
  const rates = await listExchangeRates();
  const canEdit = me.role === "owner";
  const provider = canEdit ? exchangeRateProvider() : null;
  const today = zoneDate(new Date());

  return (
    <>
      <PageHeader
        title="שערי מטבע"
        description="עסקה במטבע זר נשמרת גם בשקלים, לפי השער האחרון שידוע ביום השמירה (ובעסקה שנסגרה בהצלחה, ביום הסגירה). תיקון של שער ישן לא משנה עסקאות שכבר חושבו."
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card aria-labelledby="rates-list">
          <CardHeader id="rates-list" title="השערים האחרונים" />
          {rates.length === 0 ? (
            <p className="px-4 py-5 text-ink-soft sm:px-5">אין עדיין שערים. עד שיוזן שער, אי אפשר לשמור עסקה במטבע זר.</p>
          ) : (
            <ul className="divide-y divide-line">
              {rates.map((rate) => (
                <li key={`${rate.currency}-${rate.rateOn}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
                  <p className="min-w-0">
                    <span className="font-medium">{DEAL_CURRENCY_LABELS[rate.currency]}</span>{" "}
                    <span dir="ltr" className="tabular-nums">
                      {formatRate(rate.rate)} ₪
                    </span>{" "}
                    <span className="text-ink-soft">ב-{formatDate(rate.rateOn)}</span>
                  </p>
                  <Badge tone={rate.source === "boi" ? "accent" : "neutral"}>{rate.source === "boi" ? "מבנק ישראל" : "הוזן ידנית"}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {canEdit ? (
          <div className="space-y-5">
            <Card aria-labelledby="rates-add">
              <CardHeader id="rates-add" title="שער ידני" />
              <CardBody>
                <PlatformForm action={setExchangeRateAction} submitLabel="שמירה">
                  <SelectField label="מטבע" name="currency" required defaultValue="USD">
                    {DEAL_FOREIGN_CURRENCIES.map((currency) => (
                      <option key={currency} value={currency}>
                        {DEAL_CURRENCY_LABELS[currency]}
                      </option>
                    ))}
                  </SelectField>
                  <DateField label="תאריך" name="rate_on" max={today} defaultValue={today} required />
                  <TextField label="שער (₪ ליחידה)" name="rate" inputMode="decimal" dir="ltr" required hint="למשל 3.6512. שער קיים באותו יום מוחלף." />
                </PlatformForm>
              </CardBody>
            </Card>
            <Card aria-labelledby="rates-fetch">
              <CardHeader id="rates-fetch" title="משיכה מבנק ישראל" />
              <CardBody>
                {provider ? (
                  <PlatformForm action={fetchExchangeRatesAction} submitLabel="משיכת השערים של היום">
                    <p className="text-md text-ink-soft">השערים היציגים של יום העסקים האחרון נשמרים לכל המטבעות.</p>
                  </PlatformForm>
                ) : (
                  <p className="text-md text-ink-soft">אין עדיין חיבור לבנק ישראל. בינתיים מזינים את השער ידנית.</p>
                )}
              </CardBody>
            </Card>
          </div>
        ) : (
          <p className="text-md text-ink-soft">רק בעלי הפלטפורמה מעדכנים שערים.</p>
        )}
      </div>
    </>
  );
}
