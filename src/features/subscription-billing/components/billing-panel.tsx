"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

import {
  billingCancelAction,
  billingCancelWithdrawAction,
  billingChangeAction,
  billingMethodAction,
  billingQuoteAction,
  billingScheduledCancelAction,
  type QuoteView,
} from "../actions";
import { PURPOSE_LABELS, STATUS_LABELS, type BillingSummary } from "../summary";
import { droppedOnPurchaseLine } from "@/features/storage-addons/addons";

export type BillingPlanOption = { key: string; name: string; monthly: number; annual: number; unit: string };

type Props = { orgId: string; summary: BillingSummary; providerReady: boolean; plans: BillingPlanOption[] };

const newKey = () => crypto.randomUUID();
const vatLabel = (bp: number) => `${formatNumber(bp / 100)}%`;
// a period's last day is the day before its end
const lastDay = (end: string) => {
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

// BIL-10 (owner (494) ב): what the cancel means, in the owner's words. DRAFT wording until the lawyer approves it.
function cancellationText(c: NonNullable<BillingSummary["cancellation"]>, open: boolean): string[] {
  if (c.state === "closed") {
    return [
      open
        ? "המנוי בוטל ו-30 ימי הקריאה בלבד הסתיימו. הגישה לעסק סגורה. כדי לפתוח אותו מחדש, בחרו חבילה ושלמו עליה."
        : "המנוי בוטל ו-30 ימי הקריאה בלבד הסתיימו. הגישה לעסק סגורה. כדי לפתוח אותו מחדש, פנו לתמיכה.",
    ];
  }
  if (c.state === "read_only") {
    return [
      "המנוי בוטל והתקופה ששולמה הסתיימה. העסק במצב קריאה בלבד: אפשר לצפות בנתונים ולהוריד אותם, אבל לא לשנות.",
      c.closes_on ? `ב-${formatDate(c.closes_on)} הגישה לעסק תיסגר. כדי להמשיך לעבוד, רכשו חבילה לפני כן.` : "",
    ];
  }
  if (!c.period_end) return ["המנוי יבוטל בסוף התקופה ששולמה."];
  return [
    `המנוי יבוטל בסוף התקופה ששולמה. העסק פועל כרגיל עד ${formatDate(lastDay(c.period_end))} (כולל). אין החזר כספי על התקופה ששולמה.`,
    `מ-${formatDate(c.period_end)} העסק יעבור למצב קריאה בלבד ל-30 יום, ואחר כך הגישה אליו תיסגר.`,
  ];
}

function quoteText(view: QuoteView, plans: BillingPlanOption[]): string[] {
  const q = view.quote;
  if (!q.allowed) return [];
  if ("refused" in q) return [];
  const name = plans.find((p) => p.key === q.plan_key)?.name ?? q.plan_key;
  const total = `${formatMoney(q.total_agorot)} (כולל מע"מ ${vatLabel(q.vat_rate_bp)})`;
  const next = q.next_period_net === null ? "" : `מהמחזור הבא: ${formatMoney(q.next_period_net)} לפני מע"מ ${q.billing_cycle === "annual" ? "לשנה" : "לחודש"}.`;
  switch (q.action) {
    case "purchase":
      return [
        `חבילה ${name}, ${formatNumber(q.seats)} משתמשים.`,
        `תחויבו עכשיו ${total}, עבור ${formatDate(q.period_start)} עד ${formatDate(lastDay(q.period_end))}.`,
        next,
        droppedOnPurchaseLine(q.storage_addon_dropped_gb) ?? "",
      ];
    case "seats":
    case "upgrade":
      return [
        q.action === "seats" ? `${formatNumber(q.seats)} משתמשים, מעכשיו.` : `שדרוג לחבילה ${name}, מעכשיו.`,
        `חיוב יחסי עבור ${formatNumber(q.days_left ?? 0)} מתוך ${formatNumber(q.total_days ?? 0)} ימי המחזור שנשארו: ${total}.`,
        next,
      ];
    case "schedule":
      return [`השינוי ייכנס לתוקף ב-${formatDate(q.starts_on ?? q.period_end)}, בתחילת המחזור הבא. עד אז לא משתנה דבר ואין חיוב.`, next];
    default:
      return ["זו החבילה הנוכחית. אין מה לשנות."];
  }
}

export function BillingPanel({ orgId, summary, providerReady, plans }: Props) {
  const sub = summary.subscription;
  const [plan, setPlan] = useState(sub.plan_key && plans.some((p) => p.key === sub.plan_key) ? sub.plan_key : (plans[0]?.key ?? ""));
  const [cycle, setCycle] = useState<"monthly" | "annual">(sub.billing_cycle === "annual" ? "annual" : "monthly");
  const [seats, setSeats] = useState(String(sub.seats ?? Math.max(summary.seats_in_use, 1)));
  const [view, setView] = useState<QuoteView | null>(null);
  const [key, setKey] = useState(newKey);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const canAct = summary.owner && summary.open && providerReady;
  const setupWaiting = summary.requests.find((r) => r.kind === "setup" && (r.status === "pending" || r.status === "page_ready"));
  const openCharge = summary.requests.find((r) => r.kind === "charge" && (r.status === "pending" || r.status === "unrecorded"));
  const lastFailed = summary.requests.find((r) => r.kind === "charge" && r.status === "failed");

  const choice = () => ({ plan, cycle, seats: Number(seats) });
  const reset = () => {
    setView(null);
    setError(null);
    setNotice(null);
  };

  const quote = () =>
    start(async () => {
      reset();
      const n = Number(seats);
      if (!Number.isInteger(n) || n < 1 || n > 10_000) {
        setError("מספר המשתמשים הוא מספר שלם בין 1 ל-10,000.");
        return;
      }
      const result = await billingQuoteAction(orgId, choice());
      if (!result.ok) setError(result.message);
      else if (result.data) setView(result.data);
    });

  const confirm = () =>
    start(async () => {
      if (!view || !view.quote.allowed || !("action" in view.quote)) return;
      const result = await billingChangeAction(orgId, key, choice(), view.quote.total_agorot);
      setKey(newKey());
      setView(null);
      if (!result.ok) setError(result.message);
      else setNotice(result.message ?? null);
    });

  const method = () =>
    start(async () => {
      reset();
      const result = await billingMethodAction(orgId, newKey());
      if (!result.ok) setError(result.message);
      else setNotice(result.message ?? null);
    });

  const cancelScheduled = () =>
    start(async () => {
      reset();
      const result = await billingScheduledCancelAction(orgId);
      if (!result.ok) setError(result.message);
      else setNotice("השינוי המתוכנן בוטל.");
    });

  const withdrawCancel = () =>
    start(async () => {
      reset();
      const result = await billingCancelWithdrawAction(orgId);
      if (!result.ok) setError(result.message);
      else setNotice("הביטול בוטל. המנוי ימשיך ויתחדש כרגיל.");
    });

  const cancellation = summary.cancellation;
  const lines = view ? quoteText(view, plans) : [];
  const confirmable = view?.quote.allowed && "action" in view.quote && view.quote.action !== "none";

  return (
    <div className="space-y-5">
      <Card aria-labelledby="billing-title">
        <CardHeader id="billing-title" title="תשלום ושינוי חבילה" />
        <CardBody className="space-y-4">
          {!providerReady ? <p className="text-md text-ink-soft">התשלום מתוך המערכת עוד לא זמין. כדי לשנות חבילה, דברו איתנו.</p> : null}
          {!summary.owner ? <p className="text-md text-ink-soft">את החבילה והתשלום משנים הבעלים של העסק.</p> : null}
          {sub.paid && sub.period_end ? (
            <p className="text-md">
              {`המחזור הנוכחי: ${formatDate(sub.period_start)} עד ${formatDate(lastDay(sub.period_end))}, ${sub.billing_cycle === "annual" ? "חיוב שנתי" : "חיוב חודשי"}, ${formatNumber(sub.seats ?? 0)} משתמשים.`}
            </p>
          ) : null}
          {lastFailed && !openCharge ? (
            <p className="text-md font-medium text-danger">{`החיוב האחרון (${formatMoney(lastFailed.total_agorot)}) לא עבר. אפשר לעדכן את אמצעי התשלום ולנסות שוב.`}</p>
          ) : null}
          {openCharge ? <p className="text-md">{openCharge.status === "unrecorded" ? "אנחנו בודקים חיוב מול ספק הסליקה. לא תחויבו פעמיים." : "חיוב בטיפול. רעננו את הדף בעוד רגע."}</p> : null}

          <section aria-labelledby="method-title" className="space-y-2">
            <h3 id="method-title" className="font-semibold">אמצעי תשלום</h3>
            {summary.method ? (
              <p className="text-md">
                כרטיס שמסתיים ב-<bdi dir="ltr">{summary.method.last4}</bdi>, בתוקף עד <bdi dir="ltr">{`${String(summary.method.exp_month).padStart(2, "0")}/${summary.method.exp_year}`}</bdi>
              </p>
            ) : (
              <p className="text-md text-ink-soft">עוד לא נשמר אמצעי תשלום. הפרטים נשמרים בדף של ספק הסליקה, לא אצלנו.</p>
            )}
            {!summary.owner && setupWaiting ? <p className="text-md text-ink-soft">הבעלים של העסק התחילו לשמור אמצעי תשלום. רק הם יכולים להשלים את זה.</p> : null}
            {summary.owner && setupWaiting?.hosted_url ? (
              <a className="text-md font-medium text-accent underline" href={setupWaiting.hosted_url} rel="noreferrer">
                מעבר לדף התשלום של ספק הסליקה
              </a>
            ) : null}
            {canAct ? (
              <Button variant="secondary" onClick={method} loading={pending}>
                {summary.method ? "החלפת אמצעי תשלום" : "הוספת אמצעי תשלום"}
              </Button>
            ) : null}
          </section>

          {cancellation ? (
            <section id="billing-cancel" aria-labelledby="cancel-title" className="scroll-mt-20 space-y-2">
              <h3 id="cancel-title" className="flex flex-wrap items-center gap-2 font-semibold">
                ביטול המנוי
                <Badge tone={cancellation.state === "scheduled" ? "accent" : "danger"}>
                  {cancellation.state === "scheduled" ? "מתוכנן" : cancellation.state === "read_only" ? "קריאה בלבד" : "הגישה נסגרה"}
                </Badge>
              </h3>
              {cancellationText(cancellation, summary.open)
                .filter(Boolean)
                .map((line) => (
                  <p key={line} className="text-md">
                    {line}
                  </p>
                ))}
              {cancellation.can_withdraw ? (
                <Button variant="secondary" onClick={withdrawCancel} loading={pending}>
                  חזרה מהביטול
                </Button>
              ) : null}
              {cancellation.state !== "scheduled" && summary.owner ? (
                <p className="flex flex-wrap gap-x-4 gap-y-1 text-md">
                  <Link className="font-medium text-accent underline" href={paths.fullExport(orgId)}>
                    הורדת כל הנתונים
                  </Link>
                  {canAct ? (
                    <a className="font-medium text-accent underline" href="#billing-change">
                      בחירת חבילה ותשלום
                    </a>
                  ) : null}
                </p>
              ) : null}
            </section>
          ) : null}

          {summary.next && !cancellation ? (
            <section aria-labelledby="next-title" className="space-y-2">
              <h3 id="next-title" className="font-semibold">שינוי מתוכנן למחזור הבא</h3>
              <p className="text-md">
                {[
                  summary.next.plan_key ? `חבילה ${plans.find((p) => p.key === summary.next?.plan_key)?.name ?? summary.next.plan_key}` : null,
                  summary.next.seats ? `${formatNumber(summary.next.seats)} משתמשים` : null,
                  summary.next.billing_cycle ? (summary.next.billing_cycle === "annual" ? "חיוב שנתי" : "חיוב חודשי") : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
                {sub.period_end ? `, מ-${formatDate(sub.period_end)}` : ""}
              </p>
              {summary.owner ? (
                <Button variant="ghost" onClick={cancelScheduled} loading={pending}>
                  ביטול השינוי
                </Button>
              ) : null}
            </section>
          ) : null}

          {canAct ? (
            <section id="billing-change" aria-labelledby="change-title" className="scroll-mt-20 space-y-3">
              <h3 id="change-title" className="font-semibold">בחירת חבילה</h3>
              <div className="grid gap-3 sm:grid-cols-3">
                <SelectField label="חבילה" value={plan} onChange={(e) => { setPlan(e.target.value); setView(null); }}>
                  {plans.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField label="חיוב" value={cycle} onChange={(e) => { setCycle(e.target.value === "annual" ? "annual" : "monthly"); setView(null); }}>
                  <option value="monthly">חודשי</option>
                  <option value="annual">שנתי</option>
                </SelectField>
                <TextField
                  label="משתמשים"
                  type="number"
                  inputMode="numeric"
                  min={Math.max(summary.seats_in_use, 1)}
                  max={10000}
                  value={seats}
                  hint={`פעילים עכשיו: ${formatNumber(summary.seats_in_use)}`}
                  onChange={(e) => { setSeats(e.target.value); setView(null); }}
                />
              </div>
              <Button variant="secondary" onClick={quote} loading={pending}>
                בדיקת המחיר
              </Button>
              {view ? (
                <div className="space-y-2 rounded-md border border-line p-3" aria-live="polite">
                  {lines.filter(Boolean).map((line) => (
                    <p key={line} className="text-md">
                      {line}
                    </p>
                  ))}
                  {view.exceeding.length > 0 ? (
                    <div>
                      <p className="text-md font-medium">מעל המכסות של החבילה החדשה (שום דבר לא נמחק, אבל לא יהיה אפשר להוסיף עוד):</p>
                      <ul className="list-disc ps-5 text-md">
                        {view.exceeding.map((row) => (
                          <li key={row.key}>{`${row.label}: ${formatNumber(row.used)} מתוך ${formatNumber(row.limit)}`}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {view.switchedOff.length > 0 ? (
                    <div>
                      <p className="text-md font-medium">יכולות שייכבו:</p>
                      <ul className="list-disc ps-5 text-md">
                        {view.switchedOff.map((label) => (
                          <li key={label}>{label}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {confirmable ? (
                    <Button onClick={confirm} loading={pending}>
                      {view.quote.allowed && "action" in view.quote && view.quote.total_agorot > 0 ? `אישור וחיוב ${formatMoney(view.quote.total_agorot)}` : "אישור"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
          {summary.can_cancel ? (
            <section aria-labelledby="cancel-ask-title" className="space-y-2 border-t border-line pt-4">
              <h3 id="cancel-ask-title" className="font-semibold">ביטול המנוי</h3>
              <p className="text-md text-ink-soft">
                {sub.period_end
                  ? `המנוי יסתיים בסוף התקופה ששולמה, ב-${formatDate(lastDay(sub.period_end))}, בלי החזר כספי. אחר כך 30 יום של קריאה בלבד, ואז הגישה נסגרת.`
                  : "המנוי יסתיים בסוף התקופה ששולמה, בלי החזר כספי. אחר כך 30 יום של קריאה בלבד, ואז הגישה נסגרת."}
              </p>
              <ConfirmButton
                variant="danger-ghost"
                title="לבטל את המנוי?"
                description={
                  sub.period_end
                    ? `העסק יפעל כרגיל עד ${formatDate(lastDay(sub.period_end))}. אין החזר כספי על התקופה ששולמה. עד אז אפשר לחזור מהביטול.`
                    : "אין החזר כספי על התקופה ששולמה."
                }
                confirmLabel="ביטול המנוי"
                action={() => billingCancelAction(orgId)}
                onDone={() => setNotice("המנוי יבוטל בסוף התקופה ששולמה.")}
              >
                ביטול המנוי
              </ConfirmButton>
            </section>
          ) : null}
          <FormError message={error} />
          {/* (504) ב: a change refused while a cancel is scheduled points at the withdraw button */}
          {error && cancellation?.can_withdraw ? (
            <a className="text-md font-medium text-accent underline" href={`${paths.settingsPlan(orgId)}#billing-cancel`}>
              מעבר לחזרה מהביטול
            </a>
          ) : null}
          <FormNotice message={notice} />
        </CardBody>
      </Card>

      {summary.requests.length > 0 ? (
        <Card aria-labelledby="billing-requests-title">
          <CardHeader id="billing-requests-title" title="פעולות אחרונות" />
          <ul className="divide-y divide-line">
            {summary.requests.slice(0, 8).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
                <span>
                  {PURPOSE_LABELS[r.purpose] ?? r.purpose}
                  {r.total_agorot !== null ? ` · ${formatMoney(r.total_agorot)}` : ""}
                  <span className="text-ink-soft">{` · ${formatDate(r.created_at)}`}</span>
                </span>
                <Badge tone={r.status === "failed" ? "danger" : r.status === "paid" || r.status === "saved" ? "success" : "neutral"}>
                  {STATUS_LABELS[r.status] ?? r.status}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card aria-labelledby="invoices-title">
        <CardHeader id="invoices-title" title="חשבוניות" />
        {summary.invoices.length === 0 ? (
          <CardBody>
            <p className="text-md text-ink-soft">עוד אין חשבוניות. על כל חיוב נשלחת חשבונית באימייל לבעלים, והיא נשמרת כאן.</p>
          </CardBody>
        ) : (
          <Table caption="חשבוניות של Mexuz" hideCaption>
            <thead>
              <tr>
                <Th>מספר</Th>
                <Th>תאריך</Th>
                <Th>פירוט</Th>
                <Th>לפני מע&quot;מ</Th>
                <Th>סה&quot;כ</Th>
              </tr>
            </thead>
            <tbody>
              {summary.invoices.map((i) => (
                <Tr key={i.number}>
                  <Td className="tabular-nums">{i.number}</Td>
                  <Td>{formatDate(i.issued_on)}</Td>
                  <Td>{i.description}</Td>
                  <Td className="tabular-nums">{formatMoney(i.net_agorot)}</Td>
                  <Td className="tabular-nums">
                    {formatMoney(i.total_agorot)}
                    {i.status !== "issued" ? <span className="text-ink-soft"> · בהפקה</span> : null}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
