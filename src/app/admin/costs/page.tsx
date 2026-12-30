import type { Metadata } from "next";
import Link from "next/link";

import { buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Select, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { setAiPackPriceAction, setStorageAddonPriceAction, setUnitPriceAction, setWhatsAppPacksAction, setWhatsAppPriceAction } from "@/features/platform/actions";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { agorotToShekelText, costText, monthLabel, monthParam, previousMonth, quantityText, rowCostText, UNIT_LABELS } from "@/features/platform/costs";
import { canDo } from "@/features/platform/labels";
import { COSTS_PAGE_SIZE, getMetaCostReview, getOrgCosts, getUnitPrices, platformReady } from "@/features/platform/queries";
import { MetaCostReminder } from "@/features/platform/components/meta-cost-reminder";
import { formatDate, formatDateTime, formatMoney, formatNumber, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import { firstParam } from "@/lib/search";
import { marginText } from "@/features/whatsapp-wallet/platform";
import { getPlatformWhatsAppPrices } from "@/features/whatsapp-wallet/queries";
import { WHATSAPP_CATEGORY_LABELS } from "@/features/whatsapp-wallet/wallet";
import { getPlatformAiPacks } from "@/features/ai-packs/queries";
import { getPlatformStorageAddons } from "@/features/storage-addons/queries";

export const metadata: Metadata = { title: "עלויות" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

// ADM-07: what each business cost the platform (SMS, WhatsApp, AI, storage) against what it paid, per calendar month.
// Finance and the platform owner read it; only the platform owner sets the unit prices (logged).
export default async function AdminCostsPage({ searchParams }: Props) {
  const me = await platformReady();
  if (!me) return null;
  if (!canDo(me.role, ["finance"])) {
    return (
      <>
        <PageHeader title="עלויות" />
        <p className="text-ink-soft">הדף הזה פתוח לכספים ולבעל הפלטפורמה.</p>
      </>
    );
  }
  const current = zoneDate(new Date()).slice(0, 7);
  const params = await searchParams;
  const month = monthParam(firstParam(params.month), current);
  const page = Math.max(1, Math.min(10_000, Number(firstParam(params.page)) || 1));
  const [prices, costs, waPrices, aiPacks, storageAddons, metaCost] = await Promise.all([
    getUnitPrices(),
    getOrgCosts(month, { offset: (page - 1) * COSTS_PAGE_SIZE }),
    getPlatformWhatsAppPrices(),
    getPlatformAiPacks(),
    getPlatformStorageAddons(),
    getMetaCostReview(),
  ]);
  const pages = costs ? Math.max(1, Math.ceil(costs.total / COSTS_PAGE_SIZE)) : 1;
  const pageHref = (p: number) => `${paths.adminCosts}?month=${month}&page=${p}`;
  const months: string[] = [];
  for (let m = current; months.length < 12 && m >= "2026-01"; m = previousMonth(m)) months.push(m);
  const canEdit = me.role === "owner";
  const priceSet = (key: keyof typeof UNIT_LABELS) => prices.find((p) => p.key === key)?.priceAgorot != null;

  return (
    <>
      <PageHeader
        title="עלויות"
        description="עלות לכל ארגון מול מה ששילם, לפי חודש. נספר רק מה שהמערכת כבר שומרת: מקטעי SMS, הודעות WhatsApp שנשלחו, ואחסון. ל-AI עוד אין נתוני שימוש."
      />
      {/* backlog 24: the quarterly reminder to re-check Meta's WhatsApp cost, until this quarter is marked */}
      <MetaCostReminder review={metaCost} onCosts />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <form method="get" className="flex flex-wrap items-end gap-3" aria-label="בחירת חודש" action={paths.adminCosts}>
            <label>
              <span className="mb-1.5 block text-sm font-medium">חודש</span>
              <Select name="month" defaultValue={month} className="w-44">
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </Select>
            </label>
            <button type="submit" className={buttonClasses("secondary", "md")}>
              הצגה
            </button>
          </form>
          {costs === null ? (
            <p className="text-ink-soft">לא הצלחנו לקרוא את העלויות.</p>
          ) : (
            <div role="region" aria-label="עלויות לפי ארגון" tabIndex={0} className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full min-w-[56rem] text-md">
                <thead>
                  <tr className="border-b border-line text-sm text-ink-soft">
                    {["ארגון", "SMS", "WhatsApp", "AI", "אחסון", "עלות", "שילם (לפני מע\"מ)", "פער"].map((h) => (
                      <th key={h} scope="col" className="px-4 py-2.5 text-start font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {costs.rows.map((row) => (
                    <tr key={row.id}>
                      <th scope="row" className="px-4 py-2.5 text-start font-normal">
                        <Link href={paths.adminOrg(row.id)} className="font-medium underline underline-offset-4 hover:text-accent-strong">
                          {row.name}
                        </Link>
                        {row.deleted ? <span className="block text-sm text-ink-soft">נמחק</span> : null}
                      </th>
                      <td className="px-4 py-2.5">
                        <Usage text={quantityText("sms_segment", row.sms.quantity)} cost={costText(row.sms, priceSet("sms_segment"))} />
                      </td>
                      <td className="px-4 py-2.5">
                        <Usage text={quantityText("whatsapp_message", row.whatsapp.quantity)} cost={costText(row.whatsapp, priceSet("whatsapp_message"))} />
                      </td>
                      <td className="px-4 py-2.5">
                        <Usage text={quantityText("ai_credit", row.ai.quantity)} cost={costText(row.ai, priceSet("ai_credit"))} />
                      </td>
                      <td className="px-4 py-2.5">
                        <Usage text={quantityText("storage_gb_month", row.storage.quantity)} cost={costText(row.storage, priceSet("storage_gb_month"))} />
                      </td>
                      <td className="px-4 py-2.5 tabular-nums">{rowCostText(row)}</td>
                      <td className="px-4 py-2.5 tabular-nums">
                        {formatMoney(row.paidNetAgorot)}
                        {row.pendingInvoices > 0 ? <span className="block text-sm text-ink-soft">ממתין לחשבונית: {formatMoney(row.pendingNetAgorot)}</span> : null}
                      </td>
                      <td className="px-4 py-2.5 font-medium tabular-nums">{row.missingPrices.length > 0 ? "—" : formatMoney(row.marginAgorot)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {costs.rows.length === 0 ? <p className="px-4 py-6 text-ink-soft">אין ארגונים.</p> : null}
            </div>
          )}
          {costs && pages > 1 ? (
            <nav aria-label="דפים" className="flex items-center gap-2 text-sm">
              {page > 1 ? (
                <Link href={pageHref(page - 1)} className={buttonClasses("ghost", "sm")}>
                  הקודם
                </Link>
              ) : null}
              <span>
                דף {formatNumber(page)} מתוך {formatNumber(pages)} (לפי שם הארגון; בכל דף מהפער הנמוך ביותר)
              </span>
              {costs.nextOffset !== null ? (
                <Link href={pageHref(page + 1)} className={buttonClasses("ghost", "sm")}>
                  הבא
                </Link>
              ) : null}
            </nav>
          ) : null}
          <p className="text-sm text-ink-soft">
            האחסון של כל חודש נמדד בתחילת החודש, ולחודש בלי מדידה אין נתונים. תשלום הוא חשבוניות של מקסוז לעסק שהופקו באותו חודש; חיוב שהחשבונית שלו עוד לא הופקה מוצג בנפרד. ארגון שחסר לו מחיר מסומן „חסר מחיר” ומופיע בסוף הדף.
          </p>
        </div>

        <div className="min-w-0 space-y-5">
          <Card aria-labelledby="unit-prices">
            <CardHeader id="unit-prices" title="מחירי יחידה" />
            <CardBody className="space-y-5">
              {prices.map((price) => (
                <div key={price.key} className="space-y-2">
                  <p className="font-medium">
                    {UNIT_LABELS[price.key].title} <span className="font-normal text-ink-soft">{UNIT_LABELS[price.key].unit}</span>
                  </p>
                  {canEdit ? (
                    <PlatformForm action={setUnitPriceAction.bind(null, price.key)} submitLabel="שמירה">
                      <TextField
                        label="מחיר בשקלים, לפני מע״מ"
                        name="price"
                        inputMode="decimal"
                        dir="ltr"
                        defaultValue={agorotToShekelText(price.priceAgorot)}
                        hint="ריק: אין מחיר, והעלות לא מוצגת"
                      />
                    </PlatformForm>
                  ) : (
                    <p className="text-md">{price.priceAgorot === null ? "לא נקבע" : `${agorotToShekelText(price.priceAgorot)} ₪`}</p>
                  )}
                  {price.updatedAt ? <p className="text-sm text-ink-soft">עודכן {formatDateTime(price.updatedAt)}</p> : null}
                </div>
              ))}
              {!canEdit ? <p className="text-sm text-ink-soft">רק בעל הפלטפורמה קובע מחירים.</p> : null}
            </CardBody>
          </Card>

          {/* WA-06 (owner (751) א): the WhatsApp wallet's prices per Meta category (Meta's cost and the customer's price) and the
              load amounts businesses may buy; set by the platform owner only, logged */}
          <Card aria-labelledby="whatsapp-prices">
            <CardHeader id="whatsapp-prices" title="ארנק WhatsApp: מחירים וסכומי טעינה" />
            <CardBody className="space-y-5">
              {waPrices === null ? (
                <p className="text-md">לא הצלחנו לקרוא את המחירים.</p>
              ) : (
                <>
                  <p className="text-sm text-ink-soft">
                    מחיר להודעה לפי סוג ההודעה של WhatsApp. עלות Meta נראית רק לצוות; ללקוח מוצג רק המחיר שלו. סוג בלי מחיר ללקוח לא נשלח.
                  </p>
                  {waPrices.prices.map((price) => {
                    const margin = marginText(price);
                    return (
                      <div key={price.category} className="space-y-2">
                        <p className="font-medium">{WHATSAPP_CATEGORY_LABELS[price.category]}</p>
                        {canEdit ? (
                          <PlatformForm action={setWhatsAppPriceAction.bind(null, price.category)} submitLabel="שמירה">
                            <TextField label="עלות Meta בשקלים" name="meta_cost" inputMode="decimal" dir="ltr" defaultValue={agorotToShekelText(price.metaCostAgorot)} />
                            <TextField
                              label="מחיר ללקוח בשקלים, לפני מע״מ"
                              name="price"
                              inputMode="decimal"
                              dir="ltr"
                              defaultValue={agorotToShekelText(price.priceAgorot)}
                              hint="ריק: אין מחיר, והודעות מהסוג הזה לא יישלחו"
                            />
                          </PlatformForm>
                        ) : (
                          <p className="text-md">
                            {`עלות Meta: ${price.metaCostAgorot === null ? "לא נקבעה" : `${agorotToShekelText(price.metaCostAgorot)} ₪`} · ללקוח: ${price.priceAgorot === null ? "לא נקבע" : `${agorotToShekelText(price.priceAgorot)} ₪`}`}
                          </p>
                        )}
                        {margin ? <p className="text-sm text-ink-soft">{margin}</p> : null}
                        {price.updatedAt ? <p className="text-sm text-ink-soft">עודכן {formatDateTime(price.updatedAt)}</p> : null}
                      </div>
                    );
                  })}
                  <div className="space-y-2">
                    <p className="font-medium">סכומי טעינה</p>
                    {canEdit ? (
                      <PlatformForm action={setWhatsAppPacksAction} submitLabel="שמירה">
                        <TextField
                          label="סכומים בשקלים, לפני מע״מ"
                          name="packs"
                          dir="ltr"
                          defaultValue={waPrices.packs.map((a) => String(a / 100)).join(", ")}
                          hint="עד 5 סכומים שלמים, מופרדים בפסיק. ריק: אין טעינה בתשלום."
                        />
                      </PlatformForm>
                    ) : (
                      <p className="text-md">{waPrices.packs.length === 0 ? "לא נקבעו" : waPrices.packs.map((a) => formatMoney(a)).join(", ")}</p>
                    )}
                  </div>
                </>
              )}
            </CardBody>
          </Card>

          {/* BIL-13 (owner (822) א): AI credit packs; the table starts empty and a size without a price is not on sale */}
          <Card aria-labelledby="ai-packs">
            <CardHeader id="ai-packs" title="חבילות קרדיטי AI" />
            <CardBody className="space-y-4">
              {aiPacks === null ? (
                <p className="text-md">לא הצלחנו לקרוא את החבילות.</p>
              ) : (
                <>
                  <p className="text-sm text-ink-soft">מחיר לפני מע״מ. חבילה בלי מחיר לא מוצגת לעסקים ולא נמכרת. עד 5 חבילות למכירה.</p>
                  {aiPacks.length === 0 ? (
                    <p className="text-sm text-ink-soft">לא נקבעו חבילות.</p>
                  ) : (
                    <ul className="text-sm">
                      {aiPacks.map((p) => (
                        <li key={p.credits}>{`${formatNumber(p.credits)} קרדיטים: ${p.priceAgorot === null ? "לא נמכרת" : formatMoney(p.priceAgorot)}`}</li>
                      ))}
                    </ul>
                  )}
                  {canEdit ? (
                    <PlatformForm action={setAiPackPriceAction} submitLabel="שמירה">
                      <TextField label="מספר קרדיטים" name="credits" inputMode="numeric" dir="ltr" required />
                      <TextField label="מחיר בשקלים, לפני מע״מ" name="price" inputMode="numeric" dir="ltr" hint="ריק: החבילה לא נמכרת" />
                    </PlatformForm>
                  ) : (
                    <p className="text-sm text-ink-soft">רק בעל הפלטפורמה קובע מחירים.</p>
                  )}
                </>
              )}
            </CardBody>
          </Card>

          {/* BIL-13 storage add-ons (backlog 20א): monthly prices; the table starts empty and a size without a price is not on sale */}
          <Card aria-labelledby="storage-addons">
            <CardHeader id="storage-addons" title="תוספות אחסון" />
            <CardBody className="space-y-4">
              {storageAddons === null ? (
                <p className="text-md">לא הצלחנו לקרוא את התוספות.</p>
              ) : (
                <>
                  <p className="text-sm text-ink-soft">מחיר לחודש, לפני מע״מ. ריק מוריד את התוספת מהמכירה, ועסקים שמחזיקים בה ממשיכים במחיר האחרון. עד 5 תוספות למכירה. העלאת מחיר מגיעה לעסקים שמחזיקים בתוספת רק 30 יום אחרי השינוי, והבעלים מקבלים הודעה עכשיו; הורדת מחיר חלה מיד.</p>
                  {storageAddons.length === 0 ? (
                    <p className="text-sm text-ink-soft">לא נקבעו תוספות.</p>
                  ) : (
                    <ul className="text-sm">
                      {storageAddons.map((a) => (
                        <li key={a.gb}>
                          {`${formatNumber(a.gb)} GB: ${a.priceAgorot === null ? "בלי מחיר" : formatMoney(a.priceAgorot)}${a.onSale ? "" : " (לא נמכרת)"} · עסקים: ${formatNumber(a.holders)}`}
                          {a.holderPriceAgorot !== null && a.holderPriceAgorot !== a.priceAgorot ? ` · המחזיקים משלמים ${formatMoney(a.holderPriceAgorot)}` : null}
                          {a.pending ? ` · ${formatMoney(a.pending.priceAgorot)} מ-${formatDate(a.pending.effectiveFrom)}` : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {canEdit ? (
                    <PlatformForm action={setStorageAddonPriceAction} submitLabel="שמירה">
                      <TextField label="גודל ב-GB" name="gb" inputMode="numeric" dir="ltr" required />
                      <TextField label="מחיר חודשי בשקלים, לפני מע״מ" name="price" inputMode="numeric" dir="ltr" hint="ריק: התוספת לא נמכרת" />
                    </PlatformForm>
                  ) : (
                    <p className="text-sm text-ink-soft">רק בעל הפלטפורמה קובע מחירים.</p>
                  )}
                </>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}

function Usage({ text, cost }: { text: string; cost: string }) {
  return (
    <>
      <span className="block tabular-nums">{text}</span>
      <span className="block text-sm text-ink-soft tabular-nums">{cost}</span>
    </>
  );
}
