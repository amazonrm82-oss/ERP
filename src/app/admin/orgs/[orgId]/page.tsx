import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import {
  closeBillingChargeAction,
  resumeBillingAction,
  openSupportAction,
  setInvoiceIssueCapAction,
  setOrgStatusAction,
  setOverridesAction,
  setLandingPageBlockAction,
  setQrExternalBlockAction,
  smsGrantAction,
  updateSubscriptionAction,
  whatsappGrantAction,
} from "@/features/platform/actions";
import { billingHref } from "@/features/platform/billing-screen";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { SendingHoldCard } from "@/features/consent-report/components/sending-hold-card";
import { getPlatformSendingHold } from "@/features/consent-report/queries";
import { activationText } from "@/features/platform/activation";
import { parseSignupOrigin, signupPlanText, signupSourceText } from "@/features/platform/signup-origin";
import { ACTION_LABELS, canDo, ORG_STATUS_LABELS } from "@/features/platform/labels";
import { getInvoiceIssueCap, getOrgCosts, getOrgHealth, getPlatformBilling, getPlatformOrg, getLandingPageBlock, getQrExternalBlock, listPlans, listPlatformLog, platformReady } from "@/features/platform/queries";
import { OrgCostsCard } from "@/features/platform/components/org-costs-card";
import { OrgHealthCard } from "@/features/platform/components/org-health-card";
import { ROLE_LABELS } from "@/features/shell/labels";
import { SMS_PACKS, smsBalanceLine } from "@/features/sms-balance/packs";
import { getPlatformSmsBalance } from "@/features/sms-balance/queries";
import { whatsappWalletLine } from "@/features/whatsapp-wallet/wallet";
import { getPlatformWhatsAppWallet } from "@/features/whatsapp-wallet/queries";
import type { MembershipRole } from "@/lib/database.types";
import { formatDate, formatDateTime, formatMoney, formatNumber, zoneDate } from "@/lib/format";
import { PURPOSE_LABELS, STATUS_LABELS as BILLING_STATUS_LABELS } from "@/features/subscription-billing/summary";
import { isUuid, paths } from "@/lib/paths";
import { effectiveLimits } from "@/lib/plan-keys";

export const metadata: Metadata = { title: "כרטיס ארגון" };

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

const REASON = <TextField label="סיבה (נרשמת ביומן)" name="reason" required maxLength={500} />;

export default async function AdminOrgPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  if (!isUuid(orgId)) notFound();
  const me = await platformReady();
  if (!me) return null;
  // ADM-07: this month and the one before, in the platform's zone (finance and the platform owner only)
  const thisMonth = zoneDate(new Date()).slice(0, 7);
  const seesCosts = canDo(me.role, ["finance"]);
  const [data, plans, log, qrBlock, smsBalance, invoiceCap, billing, health, costs, waWallet, lpBlock] = await Promise.all([
    getPlatformOrg(orgId),
    listPlans(),
    listPlatformLog(orgId, 50),
    getQrExternalBlock(orgId),
    getPlatformSmsBalance(orgId),
    getInvoiceIssueCap(orgId),
    getPlatformBilling(orgId),
    getOrgHealth([orgId]),
    seesCosts ? getOrgCosts(thisMonth, { orgId, months: 2 }) : Promise.resolve(null),
    getPlatformWhatsAppWallet(orgId),
    getLandingPageBlock(orgId),
  ]);
  const billingRequests = (Array.isArray(billing?.requests) ? billing.requests : []) as Obj[];
  const billingMethod = (billing?.method ?? null) as Obj | null;
  const billingWarnings = (billing?.warnings ?? null) as Obj | null;
  if (!data) notFound();

  const org = data.org as Obj;
  const sub = (data.subscription ?? {}) as Obj;
  const plan = (data.plan ?? {}) as Obj;
  const owner = (data.owner ?? {}) as Obj;
  const members = (data.members ?? {}) as Record<string, number>;
  const counts = (data.counts ?? {}) as Obj;
  // the same rule as app.org_limit(), wave 2 defaults included
  const limits = effectiveLimits(plan.limits, sub.limit_overrides) as Obj;
  const supportUntil = str(data.support_until) || null;
  const activation = (data.activation ?? null) as Obj | null;
  // WEB-02: where the business signed up from and the plan chosen on the price list (null = nothing carried)
  const signup = (data.signup ?? null) as Obj | null;
  const origin = parseSignupOrigin(signup?.source, signup?.plan_key);
  const chosenPlan = signupPlanText(origin.planKey, plans);

  return (
    <>
      <PageHeader title={str(org.name)} description={`${ORG_STATUS_LABELS[str(org.status)] ?? str(org.status)} · הצטרף ${formatDate(str(org.created_at))}`} back={{ href: paths.adminOrgs, label: "ארגונים" }} />
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card aria-labelledby="account">
          <CardHeader id="account" title="חשבון ושימוש" />
          <CardBody>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-md">
              <dt className="text-ink-soft">בעלים</dt>
              <dd>
                {str(owner.name)} <span dir="ltr">{str(owner.email)}</span>
              </dd>
              <dt className="text-ink-soft">חבילה</dt>
              <dd>
                {str(plan.name_he)} ({str(sub.status)}), {sub.seats ? `${formatNumber(Number(sub.seats))} מושבים` : "בלי הגבלת מושבים"}
              </dd>
              <dt className="text-ink-soft">סוף ניסיון</dt>
              <dd>{sub.trial_ends_at ? formatDateTime(str(sub.trial_ends_at)) : "—"}</dd>
              <dt className="text-ink-soft">משתמשים</dt>
              <dd>
                {Object.entries(members)
                  .map(([role, count]) => `${ROLE_LABELS[role as MembershipRole] ?? role}: ${count}`)
                  .join(", ") || "—"}
              </dd>
              <dt className="text-ink-soft">רשומות</dt>
              <dd>
                {formatNumber(Number(data.records ?? 0))} מתוך {limits.max_records == null ? "ללא הגבלה" : formatNumber(Number(limits.max_records))}
              </dd>
              <dt className="text-ink-soft">אוטומציות פעילות</dt>
              <dd>{formatNumber(Number(counts.automations ?? 0))}</dd>
              <dt className="text-ink-soft">טפסים / תהליכי מכירה</dt>
              <dd>
                {formatNumber(Number(counts.forms ?? 0))} / {formatNumber(Number(counts.pipelines ?? 0))}
              </dd>
              <dt className="text-ink-soft">מקור הרשמה</dt>
              <dd>
                <bdi>{signupSourceText(origin.source)}</bdi>
              </dd>
              <dt className="text-ink-soft">חבילה שנבחרה במחירון</dt>
              <dd>{chosenPlan ?? "לא נבחרה"}</dd>
              <dt className="text-ink-soft">התחיל לעבוד</dt>
              <dd>{activation ? activationText(str(activation.activated_at), str(activation.lead_created_at), str(org.created_at)) : "עדיין לא. אין ליד אמיתי שקיבל מענה בתוך 24 שעות"}</dd>
              <dt className="text-ink-soft">כניסה אחרונה</dt>
              <dd>{data.last_sign_in_at ? formatDateTime(str(data.last_sign_in_at)) : "—"}</dd>
            </dl>
          </CardBody>
        </Card>

        {/* TRU-05: the health score, from counts only */}
        <OrgHealthCard health={health.get(orgId) ?? null} />

        {seesCosts ? <OrgCostsCard costs={costs} /> : null}

        <Card aria-labelledby="support">
          <CardHeader id="support" title="גישת תמיכה" />
          <CardBody className="space-y-3">
            {supportUntil ? (
              <>
                <p>הלקוח אישר גישת תמיכה עד {formatDateTime(supportUntil)}. הכניסה היא לצפייה בלבד, ונרשמת גם ביומן הביקורת של הלקוח.</p>
                {canDo(me.role, ["support"]) ? (
                  <ActionButton action={openSupportAction.bind(null, orgId)} pendingText="נכנסים…" variant="primary">
                    כניסה לארגון (צפייה)
                  </ActionButton>
                ) : (
                  <p className="text-sm text-ink-soft">כניסה מותרת לתפקידי תמיכה ובעלים.</p>
                )}
              </>
            ) : (
              <p className="text-md">הלקוח לא אישר גישת תמיכה. בלי אישור לא רואים את הנתונים שלו. האישור נעשה אצל הלקוח: הגדרות ← פרטי העסק ← גישת תמיכה.</p>
            )}
          </CardBody>
        </Card>

        {canDo(me.role, ["finance"]) ? (
          <Card aria-labelledby="subscription">
            <CardHeader id="subscription" title="חבילה, מושבים וניסיון" />
            <CardBody>
              <PlatformForm action={updateSubscriptionAction.bind(null, orgId)} submitLabel="שמירה">
                <SelectField label="חבילה" name="plan_key" defaultValue={str(sub.plan_key)}>
                  {/* a hidden plan is offered only to the business already on it (migration hide_free_plan) */}
                  {plans.filter((p) => p.is_public || p.key === str(sub.plan_key)).map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.name_he}
                    </option>
                  ))}
                </SelectField>
                <TextField label="מושבים" name="seats" type="number" min={1} defaultValue={sub.seats ? String(sub.seats) : ""} hint="ריק: בלי הגבלה" />
                <TextField
                  label="סוף הניסיון"
                  name="trial_ends_on"
                  type="date"
                  defaultValue={sub.trial_ends_at ? zoneDate(new Date(str(sub.trial_ends_at))) : ""}
                  hint="להארכת ניסיון בוחרים תאריך מאוחר יותר"
                />
                {REASON}
              </PlatformForm>
            </CardBody>
          </Card>
        ) : null}

        {me.role === "owner" ? (
          <Card aria-labelledby="status">
            <CardHeader id="status" title="מצב הארגון" />
            <CardBody>
              <PlatformForm action={setOrgStatusAction.bind(null, orgId)} submitLabel="שינוי מצב">
                <SelectField label="מצב" name="status" defaultValue={str(org.status)} hint="מושעה: רק הבעלים נכנס. קריאה בלבד: אי אפשר ליצור או לערוך.">
                  {Object.entries(ORG_STATUS_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </SelectField>
                {REASON}
              </PlatformForm>
            </CardBody>
          </Card>
        ) : null}

        {me.role === "owner" ? (
          <Card aria-labelledby="overrides" className="lg:col-span-2">
            <CardHeader id="overrides" title="דריסת זכאויות לארגון הזה" />
            <CardBody>
              <PlatformForm action={setOverridesAction.bind(null, orgId)} submitLabel="שמירת דריסות">
                <p className="text-sm text-ink-soft">
                  JSON. מה שכתוב כאן גובר על החבילה. מגבלה: מספר, או null לבלי הגבלה. יכולת: true או false. ריק = אין דריסות. המפתחות כמו בחבילה, למשל
                  <code dir="ltr"> {'{"max_users": 50}'}</code>.
                </p>
                <TextareaField label="מגבלות" name="limits" dir="ltr" rows={3} defaultValue={JSON.stringify(sub.limit_overrides ?? {})} />
                <TextareaField label="יכולות" name="features" dir="ltr" rows={3} defaultValue={JSON.stringify(sub.feature_overrides ?? {})} />
                {REASON}
              </PlatformForm>
            </CardBody>
          </Card>
        ) : null}

        {/* SMS-06 (owner, 18 November 2026): the prepaid SMS balance; the platform owner loads a pack by hand until a clearing
            provider is chosen (logged) */}
        <Card aria-labelledby="sms-balance">
          <CardHeader id="sms-balance" title="יתרת SMS" />
          <CardBody className="space-y-3">
            <p className="text-md">{smsBalance ? smsBalanceLine(smsBalance) : "לא הצלחנו לקרוא את היתרה."}</p>
            {me.role === "owner" ? (
              <PlatformForm action={smsGrantAction.bind(null, orgId)} submitLabel="טעינת חבילה">
                <SelectField label="חבילת SMS" name="pack" defaultValue={String(SMS_PACKS[0].segments)}>
                  {SMS_PACKS.map((p) => (
                    <option key={p.segments} value={p.segments}>
                      {`${formatNumber(p.segments)} מקטעים`}
                    </option>
                  ))}
                </SelectField>
                <TextField label="הערה (לא חובה)" name="note" maxLength={200} hint="למשל מספר הקבלה. נרשמת ביתרה של העסק." />
              </PlatformForm>
            ) : (
              <p className="text-sm text-ink-soft">טעינת חבילה מותרת לבעל הפלטפורמה.</p>
            )}
          </CardBody>
        </Card>

        {/* WA-06 (owner (751) א): the prepaid WhatsApp wallet; the platform owner loads it by hand (logged). Prices and load
            amounts are set on the costs page */}
        <Card aria-labelledby="whatsapp-wallet">
          <CardHeader id="whatsapp-wallet" title="ארנק WhatsApp" />
          <CardBody className="space-y-3">
            <p className="text-md">{waWallet ? whatsappWalletLine(waWallet) : "לא הצלחנו לקרוא את הארנק."}</p>
            {me.role === "owner" ? (
              <PlatformForm action={whatsappGrantAction.bind(null, orgId)} submitLabel="טעינת הארנק">
                <TextField label="סכום בשקלים, לפני מע״מ" name="amount" inputMode="numeric" dir="ltr" required hint="סכום שלם, 1 עד 100,000" />
                <TextField label="הערה (לא חובה)" name="note" maxLength={200} hint="למשל מספר הקבלה. נשמרת ביומן הארנק ונראית לצוות בלבד, לא לעסק." />
              </PlatformForm>
            ) : (
              <p className="text-sm text-ink-soft">טעינת הארנק מותרת לבעל הפלטפורמה.</p>
            )}
          </CardBody>
        </Card>

        {/* RVW-124 (owner (452) ב): the caps on new invoice issue requests; the platform owner may set other ones (logged) */}
        <Card aria-labelledby="invoice-cap">
          <CardHeader id="invoice-cap" title="מכסת בקשות להפקת מסמכים" />
          <CardBody className="space-y-3">
            {invoiceCap ? (
              <p className="text-md">
                {`עד ${formatNumber(invoiceCap.daily)} בקשות ביום ועד ${formatNumber(invoiceCap.hourly)} לאדם בשעה. היום נפתחו ${formatNumber(invoiceCap.today)}.`}
              </p>
            ) : (
              <p className="text-md">לא הצלחנו לקרוא את המכסה.</p>
            )}
            {me.role === "owner" && invoiceCap ? (
              <PlatformForm action={setInvoiceIssueCapAction.bind(null, orgId)} submitLabel="שמירת המכסה">
                <TextField
                  label="ביום"
                  name="daily"
                  inputMode="numeric"
                  defaultValue={invoiceCap.dailyOverride === null ? "" : String(invoiceCap.dailyOverride)}
                  hint={`ריק = ברירת המחדל (${formatNumber(invoiceCap.dailyDefault)}).`}
                />
                <TextField
                  label="לאדם בשעה"
                  name="hourly"
                  inputMode="numeric"
                  defaultValue={invoiceCap.hourlyOverride === null ? "" : String(invoiceCap.hourlyOverride)}
                  hint={`ריק = ברירת המחדל (${formatNumber(invoiceCap.hourlyDefault)}).`}
                />
              </PlatformForm>
            ) : (
              <p className="text-sm text-ink-soft">את המכסה משנה בעל הפלטפורמה.</p>
            )}
          </CardBody>
        </Card>

        {/* BIL-02..BIL-07, owner (460) א: the business's subscription billing; finance staff close an unclear charge */}
        <Card aria-labelledby="billing">
          <CardHeader id="billing" title="חיובי מנוי" />
          <CardBody className="space-y-3">
            {billing === null ? <p className="text-md">לא הצלחנו לקרוא את החיובים.</p> : null}
            {/* ADM-02: the full history (charges and Mexuz's invoices) on the billing screen, for finance and the platform owner */}
            {canDo(me.role, ["finance"]) ? (
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                <Link href={billingHref({ view: "requests", org: orgId })} className="text-accent-strong underline underline-offset-4">
                  כל החיובים של העסק
                </Link>
                <Link href={billingHref({ view: "invoices", org: orgId })} className="text-accent-strong underline underline-offset-4">
                  החשבוניות של העסק
                </Link>
              </p>
            ) : null}
            {billingWarnings && (num(billingWarnings.our_failures) > 0 || num(billingWarnings.invoices_pending) > 0 || billingWarnings.our_failure_alarm === true || billingWarnings.seats_over_max === true) ? (
              <p role="status" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
                {num(billingWarnings.our_failures) > 0
                  ? `תקלות אצלנו ב-7 הימים האחרונים: ${formatNumber(num(billingWarnings.our_failures))} (${str(billingWarnings.last_our_code)}). הלקוח לא חויב בהן, והחידוש ינסה שוב מחר. `
                  : ""}
                {num(billingWarnings.invoices_pending) > 0 ? `חשבוניות שעוד לא הופקו: ${formatNumber(num(billingWarnings.invoices_pending))}.` : ""}
                {billingWarnings.our_failure_alarm === true ? ` מחזור החידוש נעצר אחרי שלושה ימים קלנדריים של תקלה אצלנו: בדקו את מפתח ההצפנה ואת ספק הסליקה, ואז חדשו את ניסיונות החיוב${str(billingWarnings.last_our_code) === "token_unreadable" ? ", או בקשו מבעל העסק לשמור שוב את אמצעי התשלום" : ""}.` : ""}
                {billingWarnings.seats_over_max === true ? " החידוש חייב יותר משתמשים מהמותר בחבילה." : ""}
              </p>
            ) : null}
            {billingMethod ? (
              <p className="text-md">
                אמצעי תשלום: כרטיס שמסתיים ב-<bdi dir="ltr">{str(billingMethod.last4)}</bdi>
              </p>
            ) : billing ? (
              <p className="text-md text-ink-soft">אין אמצעי תשלום שמור.</p>
            ) : null}
            {billingWarnings?.our_failure_alarm === true && canDo(me.role, ["finance"]) ? (
              <PlatformForm action={resumeBillingAction.bind(null, orgId)} submitLabel="חידוש ניסיונות החיוב">
                <p className="text-sm text-ink-soft">אחרי שהתקלה אצלנו תוקנה. החיוב ינוסה שוב בסבב היומי הבא.</p>
              </PlatformForm>
            ) : null}
            {billingRequests.length === 0 && billing ? <p className="text-md text-ink-soft">אין חיובים.</p> : null}
            <ul className="divide-y divide-line">
              {billingRequests.slice(0, 20).map((r) => (
                <li key={str(r.id)} className="space-y-2 py-2 text-md">
                  <p>
                    {PURPOSE_LABELS[str(r.purpose)] ?? str(r.purpose)}
                    {typeof r.total_agorot === "number" ? ` · ${formatMoney(r.total_agorot)}` : ""}
                    {` · ${BILLING_STATUS_LABELS[str(r.status)] ?? str(r.status)}`}
                    {str(r.error_code) ? ` · ${str(r.error_code)}` : ""}
                    {str(r.provider_reported) ? ` · הספק דיווח: ${str(r.provider_reported)}` : ""}
                    <span className="text-ink-soft">{` · ${formatDateTime(str(r.created_at))}`}</span>
                  </p>
                  {r.status === "unrecorded" && canDo(me.role, ["finance"]) ? (
                    <PlatformForm action={closeBillingChargeAction.bind(null, orgId, str(r.id))} submitLabel="סגירת החיוב">
                      <SelectField label="מה נמצא אצל ספק הסליקה" name="outcome" required defaultValue="">
                        <option value="" disabled>
                          בחרו
                        </option>
                        <option value="charged">החיוב בוצע</option>
                        <option value="not_charged">החיוב לא בוצע</option>
                      </SelectField>
                      <TextField label="מה נבדק (נרשם ביומן)" name="note" required maxLength={500} />
                    </PlatformForm>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>

        {/* CNS-11: the platform owner's hold on the business's sending to customers */}
        <SendingHoldCard orgId={orgId} hold={await getPlatformSendingHold(orgId)} canChange={me.role === "owner" || me.role === "support"} />

        {/* BIZ-03 (owner, 27 October 2026, answer (ה)): the emergency switch for the business's external QR links */}
        <Card aria-labelledby="qr-external">
          <CardHeader id="qr-external" title="קישורים חיצוניים בקודי QR" />
          <CardBody className="space-y-3">
            {qrBlock.blocked ? (
              <p role="status" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
                כבויים{qrBlock.changedAt ? ` מאז ${formatDateTime(qrBlock.changedAt)}` : ""}
                {qrBlock.reason ? `. סיבה: ${qrBlock.reason}` : ""}. מי שסורק קוד שפותח קישור חיצוני רואה שהקוד אינו פעיל.
              </p>
            ) : (
              <p className="text-md">פעילים. קוד שפותח קישור חיצוני מראה קודם דף מעבר עם שם האתר ושם העסק.</p>
            )}
            {canDo(me.role, ["support"]) ? (
              <PlatformForm
                action={setQrExternalBlockAction.bind(null, orgId, !qrBlock.blocked)}
                submitLabel={qrBlock.blocked ? "החזרת הקישורים החיצוניים" : "כיבוי הקישורים החיצוניים"}
              >
                <p className="text-sm text-ink-soft">
                  {qrBlock.blocked
                    ? "הקודים של העסק שפותחים קישור חיצוני יחזרו לעבוד מיד."
                    : "לשימוש לרעה בלבד, למשל הפניה לאתר מתחזה. קודים שפותחים טופס, דף קביעת תור או כרטיס ביקור ממשיכים לעבוד."}
                </p>
                {REASON}
              </PlatformForm>
            ) : (
              <p className="text-sm text-ink-soft">את המתג מפעילים תפקידי תמיכה ובעלים.</p>
            )}
          </CardBody>
        </Card>

        {/* CMP-06 (owner (1159) א): the emergency switch for the business's landing pages */}
        <Card aria-labelledby="landing-block">
          <CardHeader id="landing-block" title="דפי נחיתה" />
          <CardBody className="space-y-3">
            {lpBlock.blocked ? (
              <p role="status" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
                מושבתים{lpBlock.changedAt ? ` מאז ${formatDateTime(lpBlock.changedAt)}` : ""}
                {lpBlock.reason ? `. סיבה: ${lpBlock.reason}` : ""}. מי שפותח דף נחיתה של העסק רואה שהדף לא נמצא.
              </p>
            ) : (
              <p className="text-md">פעילים.</p>
            )}
            {canDo(me.role, ["support"]) ? (
              <PlatformForm
                action={setLandingPageBlockAction.bind(null, orgId, !lpBlock.blocked)}
                submitLabel={lpBlock.blocked ? "החזרת דפי הנחיתה" : "השבתת דפי הנחיתה"}
              >
                <p className="text-sm text-ink-soft">
                  {lpBlock.blocked
                    ? "דפי הנחיתה של העסק יחזרו לעבוד מיד."
                    : "לשימוש לרעה בלבד, למשל דף מתחזה. כל דפי הנחיתה של העסק עונים \"לא נמצא\", ובעלי העסק מקבלים הודעה (בלי הסיבה)."}
                </p>
                {REASON}
              </PlatformForm>
            ) : (
              <p className="text-sm text-ink-soft">את המתג מפעילים תפקידי תמיכה ובעלים.</p>
            )}
          </CardBody>
        </Card>
      </div>

      <Card aria-labelledby="org-log" className="mt-5">
        <CardHeader id="org-log" title="פעולות פלטפורמה על הארגון" />
        {log.length === 0 ? (
          <p className="px-4 py-5 text-ink-soft sm:px-5">אין פעולות.</p>
        ) : (
          <ul className="divide-y divide-line">
            {log.map((l) => (
              <li key={String(l.id)} className="px-4 py-3 sm:px-5">
                <p className="font-medium">{ACTION_LABELS[str(l.action)] ?? str(l.action)}</p>
                <p className="text-sm text-ink-soft">
                  {formatDateTime(str(l.created_at))} · <span dir="ltr">{str(l.actor_email)}</span>
                  {str((l.details as Obj)?.reason) ? ` · ${str((l.details as Obj).reason)}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
