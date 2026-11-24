import type { Metadata } from "next";
import Link from "next/link";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { SelectField, TextField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Tabs } from "@/components/ui/tabs";
import { closeBillingChargeAction, resumeBillingAction } from "@/features/platform/actions";
import { listPlatformBillingBusinesses, listPlatformBillingInvoices, listPlatformBillingRequests } from "@/features/platform/billing-queries";
import {
  BILLING_VIEWS,
  BUSINESS_STATES,
  billingFilters,
  billingHref,
  businessBillingNotes,
  INVOICE_STATUSES,
  REQUEST_PURPOSES,
  REQUEST_STATUSES,
  type BillingFilters,
  type BillingView,
  type BusinessState,
  type InvoiceStatus,
  type PlatformBillingBusiness,
  type PlatformBillingInvoice,
  type PlatformBillingRequest,
} from "@/features/platform/billing-screen";
import { PlatformForm } from "@/features/platform/components/platform-form";
import { canDo, ORG_STATUS_LABELS } from "@/features/platform/labels";
import { platformReady } from "@/features/platform/queries";
import { PURPOSE_LABELS, STATUS_LABELS } from "@/features/subscription-billing/summary";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "חיובים" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const REQUEST_TONES: Record<string, BadgeTone> = {
  unrecorded: "danger",
  failed: "warning",
  paid: "success",
  released: "neutral",
  pending: "accent",
  page_ready: "accent",
  saved: "success",
};
const CYCLE_LABELS: Record<string, string> = { monthly: "חודשי", annual: "שנתי" };

const BusinessLink = ({ orgId, name, view }: { orgId: string; name: string | null; view: BillingView }) => (
  <Link href={billingHref({ view, org: orgId })} className="text-accent-strong underline underline-offset-4">
    {name ?? "עסק שנמחק"}
  </Link>
);

// ADM-02: Mexuz's subscription billing across businesses: charges (with the unclear ones waiting for staff), Mexuz's own
// invoices and each business's billing state. Read with the staff member's session; finance and the platform owner only
// (the database refuses everyone else, and logs each read). Closing an unclear charge and resuming a cycle stopped by our
// own failures use the existing finance actions. Refunds and credits are not stored by billing; coupons wait for BIL-12.
export default async function AdminBillingPage({ searchParams }: Props) {
  const me = await platformReady();
  if (!me) return null;
  if (!canDo(me.role, ["finance"])) {
    return (
      <>
        <PageHeader title="חיובים" />
        <p className="text-ink-soft">את מסך החיובים רואים בעלי הפלטפורמה וצוות הכספים. חיובי עסק אחד מופיעים בכרטיס הארגון.</p>
      </>
    );
  }
  const f = billingFilters(await searchParams);
  const finance = canDo(me.role, ["finance"]);

  return (
    <>
      <PageHeader
        title="חיובים"
        description="חיובי המנוי של העסקים, החשבוניות של Mexuz ומצב החיוב של כל עסק. כל צפייה נרשמת ביומן."
      />
      <Tabs
        label="תצוגה"
        className="mb-4"
        items={(Object.keys(BILLING_VIEWS) as BillingView[]).map((view) => ({
          href: billingHref({ view, org: f.org }),
          label: BILLING_VIEWS[view],
          current: f.view === view,
        }))}
      />
      {f.view === "requests" ? <RequestsView f={f} finance={finance} /> : null}
      {f.view === "invoices" ? <InvoicesView f={f} /> : null}
      {f.view === "businesses" ? <BusinessesView f={f} finance={finance} /> : null}
    </>
  );
}

function OrgFilterNote({ f, name }: { f: BillingFilters; name: string | null }) {
  if (!f.org) return null;
  return (
    <p className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-md">
      <span>
        עסק אחד: <span className="font-medium">{name ?? "עסק"}</span>
      </span>
      <Link href={paths.adminOrg(f.org)} className="text-accent-strong underline underline-offset-4">
        כרטיס הארגון
      </Link>
      <Link href={billingHref({ ...f, org: null })} className="text-accent-strong underline underline-offset-4">
        כל העסקים
      </Link>
    </p>
  );
}

const ReadFailed = () => <p className="text-md">לא הצלחנו לקרוא את הנתונים. נסו לרענן את הדף.</p>;

async function RequestsView({ f, finance }: { f: BillingFilters; finance: boolean }) {
  const list = await listPlatformBillingRequests(f);
  if (!list) return <ReadFailed />;
  const c = list.counts;
  return (
    <>
      <OrgFilterNote f={f} name={list.items[0]?.business ?? null} />
      <Tabs
        label="סינון לפי מצב"
        className="mb-4"
        items={[
          { href: billingHref({ ...f, status: null }), label: "הכול", current: f.status === null, count: c.total ?? 0 },
          ...REQUEST_STATUSES.map((status) => ({
            href: billingHref({ ...f, status }),
            label: STATUS_LABELS[status] ?? status,
            current: f.status === status,
            count: c[status] ?? 0,
          })),
        ]}
      />
      <nav aria-label="סינון לפי סוג" className="mb-4 flex flex-wrap gap-x-3 gap-y-1 text-sm">
        <span className="text-ink-soft">סוג:</span>
        {[null, ...REQUEST_PURPOSES].map((purpose) => (
          <Link
            key={purpose ?? "all"}
            href={billingHref({ ...f, purpose })}
            aria-current={f.purpose === purpose ? "page" : undefined}
            className={f.purpose === purpose ? "font-semibold text-ink" : "text-accent-strong underline underline-offset-4"}
          >
            {purpose ? (PURPOSE_LABELS[purpose] ?? purpose) : "הכול"}
          </Link>
        ))}
      </nav>
      {(c.failed_ours ?? 0) > 0 ? (
        <p className="mb-4 text-sm text-ink-soft">
          מתוכם {formatNumber(c.failed_ours ?? 0)} לא עברו בגלל תקלה אצלנו (הלקוח לא חויב בהם).
        </p>
      ) : null}
      {list.items.length === 0 ? <p className="text-ink-soft">אין חיובים כאן.</p> : null}
      <ul className="space-y-3">
        {list.items.map((r) => (
          <li key={r.id}>
            <RequestCard r={r} finance={finance} />
          </li>
        ))}
      </ul>
      {list.more ? <p className="mt-4 text-sm text-ink-soft">מוצגים {formatNumber(list.items.length)} האחרונים. סננו כדי לראות עוד.</p> : null}
    </>
  );
}

function RequestCard({ r, finance }: { r: PlatformBillingRequest; finance: boolean }) {
  return (
    <Card className="space-y-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">
            <BusinessLink orgId={r.organization_id} name={r.business} view="requests" />
            {" · "}
            {PURPOSE_LABELS[r.purpose] ?? r.purpose}
            {r.purpose === "renewal" ? ` (ניסיון ${r.attempt} מתוך 3)` : ""}
          </p>
          <p className="text-sm text-ink-soft">
            {r.total_agorot !== null ? `${formatMoney(r.total_agorot)} כולל מע"מ · ` : ""}
            {r.plan_key ? `${r.plan_key}${r.billing_cycle ? `, ${CYCLE_LABELS[r.billing_cycle] ?? r.billing_cycle}` : ""}${r.seats ? `, ${r.seats} מושבים` : ""} · ` : ""}
            {r.period_start ? `${formatDate(r.period_start)}${r.period_end ? `-${formatDate(r.period_end)}` : ""} · ` : ""}
            {formatDateTime(r.created_at)}
          </p>
          {r.error_code || r.provider_reported || r.closed_by_staff ? (
            <p className="text-sm text-ink-soft">
              {r.error_code ? (
                <>
                  קוד: <bdi dir="ltr">{r.error_code}</bdi>
                  {r.our_side ? " (תקלה אצלנו)" : ""}
                </>
              ) : null}
              {r.provider_reported ? ` · הספק דיווח: ${r.provider_reported}` : ""}
              {r.closed_by_staff ? ` · נסגר בידי הצוות${r.closed_at ? ` ב-${formatDateTime(r.closed_at)}` : ""}` : ""}
            </p>
          ) : null}
        </div>
        <Badge tone={REQUEST_TONES[r.status] ?? "neutral"}>{STATUS_LABELS[r.status] ?? r.status}</Badge>
      </div>
      {r.status === "unrecorded" && finance ? (
        <PlatformForm action={closeBillingChargeAction.bind(null, r.organization_id, r.id)} submitLabel="סגירת החיוב" className="space-y-3">
          <p className="text-sm text-ink-soft">
            בדקו אצל ספק הסליקה לפי מזהה החיוב <bdi dir="ltr">{r.id}</bdi>.
          </p>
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
    </Card>
  );
}

async function InvoicesView({ f }: { f: BillingFilters }) {
  const list = await listPlatformBillingInvoices(f);
  if (!list) return <ReadFailed />;
  const c = list.counts;
  return (
    <>
      <OrgFilterNote f={f} name={list.items[0]?.business_name ?? null} />
      <Tabs
        label="סינון לפי מצב"
        className="mb-4"
        items={[
          { href: billingHref({ ...f, invoiceStatus: null }), label: "הכול", current: f.invoiceStatus === null, count: c.total ?? 0 },
          ...(Object.keys(INVOICE_STATUSES) as InvoiceStatus[]).map((status) => ({
            href: billingHref({ ...f, invoiceStatus: status }),
            label: INVOICE_STATUSES[status],
            current: f.invoiceStatus === status,
            count: c[status] ?? 0,
          })),
        ]}
      />
      <p className="mb-4 text-sm text-ink-soft">סך החשבוניות{f.org ? " של העסק" : ""}: {formatMoney(c.total_agorot ?? 0)} כולל מע&quot;מ.</p>
      {list.items.length === 0 ? <p className="text-ink-soft">אין חשבוניות כאן.</p> : null}
      <ul className="space-y-3">
        {list.items.map((i) => (
          <li key={i.number}>
            <InvoiceCard i={i} />
          </li>
        ))}
      </ul>
      {list.more ? <p className="mt-4 text-sm text-ink-soft">מוצגות {formatNumber(list.items.length)} האחרונות. סננו כדי לראות עוד.</p> : null}
    </>
  );
}

function InvoiceCard({ i }: { i: PlatformBillingInvoice }) {
  return (
    <Card className="space-y-1 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">
            חשבונית <bdi className="tabular-nums">{i.number}</bdi>
            {" · "}
            {i.business_exists ? <BusinessLink orgId={i.organization_id} name={i.business_name} view="invoices" /> : `${i.business_name} (העסק נמחק)`}
          </p>
          <p className="text-sm break-words text-ink-soft">{i.description}</p>
          <p className="text-sm text-ink-soft">
            {formatDate(i.issued_on)} · {formatMoney(i.net_agorot)} + מע&quot;מ {formatMoney(i.vat_agorot)} = {formatMoney(i.total_agorot)}
            {i.status === "issued" ? (i.emailed ? " · נשלחה באימייל" : " · לא נשלחה באימייל") : ""}
            {i.requeued ? " · נשלחה שוב להפקה" : ""}
            {i.error_code ? (
              <>
                {" · קוד: "}
                <bdi dir="ltr">{i.error_code}</bdi>
              </>
            ) : null}
          </p>
        </div>
        <Badge tone={i.status === "issued" ? "success" : "warning"}>{INVOICE_STATUSES[i.status as InvoiceStatus] ?? i.status}</Badge>
      </div>
    </Card>
  );
}

async function BusinessesView({ f, finance }: { f: BillingFilters; finance: boolean }) {
  const list = await listPlatformBillingBusinesses(f);
  if (!list) return <ReadFailed />;
  return (
    <>
      <Tabs
        label="סינון לפי מצב"
        className="mb-4"
        items={[
          ...(Object.keys(BUSINESS_STATES) as BusinessState[]).map((state) => ({
            href: billingHref({ view: "businesses", state }),
            label: BUSINESS_STATES[state],
            current: f.state === state,
          })),
          { href: billingHref({ view: "businesses", state: "all" }), label: "כל העסקים עם חיוב", current: f.state === null },
        ]}
      />
      {list.items.length === 0 ? <p className="text-ink-soft">אין עסקים כאן.</p> : null}
      <ul className="space-y-3">
        {list.items.map((b) => (
          <li key={b.organization_id}>
            <BusinessCard b={b} finance={finance} />
          </li>
        ))}
      </ul>
      {list.more ? <p className="mt-4 text-sm text-ink-soft">מוצגים {formatNumber(list.items.length)} עסקים. סננו כדי לראות עוד.</p> : null}
    </>
  );
}

function BusinessCard({ b, finance }: { b: PlatformBillingBusiness; finance: boolean }) {
  const notes = businessBillingNotes(b);
  return (
    <Card className="space-y-2 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">
            <Link href={paths.adminOrg(b.organization_id)} className="text-accent-strong underline underline-offset-4">
              {b.business}
            </Link>
            {b.deleted ? " (נמחק)" : ""}
          </p>
          <p className="text-sm text-ink-soft">
            {b.plan_key ?? "בלי חבילה"}
            {b.billing_cycle ? `, ${CYCLE_LABELS[b.billing_cycle] ?? b.billing_cycle}` : ""}
            {b.seats ? `, ${b.seats} מושבים` : ""}
            {b.period_end ? ` · שולם עד ${formatDate(b.period_end)}` : ""}
            {b.cancel_at_period_end ? " · יבוטל בסוף התקופה" : ""}
            {b.last_paid_at ? ` · תשלום אחרון ${formatDate(b.last_paid_at)}` : ""}
          </p>
          {b.next ? (
            <p className="text-sm text-ink-soft">
              שינוי מהמחזור הבא:{" "}
              {[b.next.plan_key, b.next.billing_cycle ? (CYCLE_LABELS[b.next.billing_cycle] ?? b.next.billing_cycle) : null, b.next.seats ? `${b.next.seats} מושבים` : null]
                .filter(Boolean)
                .join(", ")}
            </p>
          ) : null}
        </div>
        <Badge tone={b.org_status === "active" ? "success" : b.org_status === "read_only" || b.org_status === "suspended" ? "danger" : "neutral"}>
          {ORG_STATUS_LABELS[b.org_status] ?? b.org_status}
        </Badge>
      </div>
      {notes.length > 0 ? (
        <ul className="list-disc space-y-0.5 ps-5 text-sm">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
        <Link href={billingHref({ view: "requests", org: b.organization_id })} className="text-accent-strong underline underline-offset-4">
          היסטוריית החיובים
        </Link>
        <Link href={billingHref({ view: "invoices", org: b.organization_id })} className="text-accent-strong underline underline-offset-4">
          החשבוניות
        </Link>
      </p>
      {b.our_stop && finance ? (
        <PlatformForm action={resumeBillingAction.bind(null, b.organization_id)} submitLabel="חידוש ניסיונות החיוב">
          <p className="text-sm text-ink-soft">אחרי שהתקלה אצלנו תוקנה. החיוב ינוסה שוב בסבב היומי הבא.</p>
        </PlatformForm>
      ) : null}
    </Card>
  );
}
