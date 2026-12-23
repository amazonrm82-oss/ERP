import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-picker";
import { SelectField } from "@/components/ui/field";
import { BackIcon } from "@/components/ui/icons";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { Wordmark } from "@/components/wordmark";
import {
  ACCOUNTANT_REASON_TEXT,
  accountantPeriod,
  DOCUMENT_STATE_LABELS,
  documentStatusLabel,
  documentTypeLabel,
  isAccountantTab,
  ledgerRefusal,
  paymentMethodLabel,
  paymentStatusLabel,
  type AccountantReason,
  type AccountantTab,
} from "@/features/accountant/model";
import { accountantExportPath, accountantHomePath, accountantOrgPath } from "@/features/accountant/paths";
import { getAccountantCustomers, getAccountantDocuments, getAccountantHome, getAccountantLedger, getAccountantPayments } from "@/features/accountant/queries";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { lineMuted, lineNote, lineTitle, parseLedger } from "@/features/balances/ledger";
import { requireAgreement } from "@/features/legal/queries";
import { requireUser } from "@/lib/auth";
import { formatDate, formatMoney, zoneDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "רואה חשבון" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<{ tab?: string; from?: string; to?: string; customer?: string }>;
};

const TAB_LABELS: Record<AccountantTab, string> = { documents: "מסמכים", payments: "תשלומים", ledger: "כרטסת לקוח" };
const day = (iso: string) => formatDate(`${iso}T12:00:00Z`);
const amount = (agorot: number) => (agorot === 0 ? "" : formatMoney(agorot));

function Refusal({ reason, orgId, tab }: { reason: AccountantReason; orgId: string; tab: AccountantTab }) {
  return (
    <Card>
      <CardBody className="space-y-2">
        <p className="text-md text-ink">{ACCOUNTANT_REASON_TEXT[reason]}</p>
        {reason === "mfa" ? (
          <Link href={`${paths.loginMfa}?next=${encodeURIComponent(accountantOrgPath(orgId, { tab }))}`} className={buttonClasses("primary", "sm")}>
            כניסה עם אימות דו-שלבי
          </Link>
        ) : null}
      </CardBody>
    </Card>
  );
}

function ExportLinks({ orgId, query }: { orgId: string; query: Record<string, string> }) {
  return (
    <div className="flex flex-wrap gap-2">
      <a href={accountantExportPath(orgId, { ...query, format: "csv" })} className={buttonClasses("secondary", "sm")}>
        ייצוא CSV
      </a>
      <a href={accountantExportPath(orgId, { ...query, format: "xlsx" })} className={buttonClasses("secondary", "sm")}>
        ייצוא Excel
      </a>
    </div>
  );
}

/**
 * CHN-03: one business, as its accountant sees it: documents, payments and a customer's ledger in a period, each with an
 * export. Read only; every read goes through the accountant_* definers, which check the live grant and two-step
 * verification each time and log the read in the business's audit log.
 */
export default async function AccountantOrgPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  if (!isUuid(orgId)) notFound();
  await requireUser();
  await requireAgreement(accountantOrgPath(orgId));
  const query = await searchParams;
  const tab: AccountantTab = isAccountantTab(query.tab) ? query.tab : "documents";
  const period = accountantPeriod(zoneDate(new Date()), query.from, query.to);
  const home = await getAccountantHome();
  const business = home.businesses.find((b) => b.organization_id === orgId) ?? null;

  const tabs = (["documents", "payments", "ledger"] as const).map((key) => ({
    href: accountantOrgPath(orgId, { tab: key, from: period.from, to: period.to }),
    label: TAB_LABELS[key],
    current: key === tab,
  }));

  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-6xl space-y-4 px-4 pt-2 pb-16 sm:px-6">
        <Link href={accountantHomePath} className="inline-flex min-h-11 items-center gap-1 text-md text-ink-soft hover:text-ink">
          <BackIcon className="size-4" />
          כל העסקים
        </Link>
        <div>
          <h1 className="text-2xl font-semibold break-words">{business?.name ?? "עסק"}</h1>
          <p className="mt-1 text-ink-soft">צפייה בלבד, כרואה חשבון. כל צפייה וייצוא נרשמים אצל העסק.</p>
        </div>
        {!business ? (
          <Refusal reason="none" orgId={orgId} tab={tab} />
        ) : (
          <>
            <Tabs items={tabs} label="מה להציג" />
            <form method="get" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="tab" value={tab} />
              {query.customer ? <input type="hidden" name="customer" value={query.customer} /> : null}
              <DateField label="מתאריך" name="from" defaultValue={period.from} />
              <DateField label="עד תאריך" name="to" defaultValue={period.to} />
              <button type="submit" className={buttonClasses("secondary", "md")}>
                הצגה
              </button>
            </form>
            {tab === "documents" ? <DocumentsTab orgId={orgId} period={period} /> : null}
            {tab === "payments" ? <PaymentsTab orgId={orgId} period={period} /> : null}
            {tab === "ledger" ? <LedgerTab orgId={orgId} period={period} customer={query.customer ?? null} /> : null}
          </>
        )}
      </main>
    </div>
  );
}

async function DocumentsTab({ orgId, period }: { orgId: string; period: { from: string; to: string } }) {
  const answer = await getAccountantDocuments(orgId, period);
  if (!answer.allowed) return <Refusal reason={answer.reason} orgId={orgId} tab="documents" />;
  return (
    <div className="space-y-3">
      <ExportLinks orgId={orgId} query={{ kind: "documents", from: period.from, to: period.to }} />
      {answer.more ? <p className="text-md text-ink">מוצגים 500 המסמכים האחרונים בתקופה. קצרו את התקופה, או ייצאו (עד 5,000).</p> : null}
      {answer.documents.length === 0 ? (
        <p className="text-md text-ink-soft">אין מסמכים בתקופה הזאת.</p>
      ) : (
        <Table caption="מסמכים" hideCaption>
          <thead>
            <tr>
              <Th>תאריך</Th>
              <Th>מסמך</Th>
              <Th>לקוח</Th>
              <Th className="text-end">סה&quot;כ</Th>
              <Th>תשלום</Th>
              <Th>סטטוס</Th>
            </tr>
          </thead>
          <tbody>
            {answer.documents.map((doc) => (
              <Tr key={doc.id}>
                <Td className="whitespace-nowrap">{day(doc.date)}</Td>
                <Td>
                  <Link href={`/accountant/${orgId}/documents/${doc.id}`} className="text-accent-strong underline underline-offset-4">
                    {`${documentTypeLabel(doc.type)}${doc.number ? ` ${doc.number}` : ""}`}
                  </Link>
                </Td>
                <Td className="min-w-40">
                  {doc.customer?.name ?? ""}
                  {doc.customer?.tax_id ? <span className="block text-sm text-ink-soft" dir="ltr">{doc.customer.tax_id}</span> : null}
                </Td>
                <Td className="text-end tabular-nums whitespace-nowrap">{formatMoney(doc.amount)}</Td>
                <Td className="whitespace-nowrap">
                  {doc.state && DOCUMENT_STATE_LABELS[doc.state] ? DOCUMENT_STATE_LABELS[doc.state] : ""}
                  {doc.state === "partial" || doc.state === "unpaid" ? <span className="block text-sm text-ink-soft">{`יתרה ${formatMoney(doc.balance ?? 0)}`}</span> : null}
                </Td>
                <Td className="whitespace-nowrap">
                  {doc.status === "cancelled" ? <Badge tone="danger">{documentStatusLabel(doc.status)}</Badge> : documentStatusLabel(doc.status)}
                  {doc.imported ? <span className="block text-sm text-ink-soft">מיובא</span> : null}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

async function PaymentsTab({ orgId, period }: { orgId: string; period: { from: string; to: string } }) {
  const answer = await getAccountantPayments(orgId, period);
  if (!answer.allowed) return <Refusal reason={answer.reason} orgId={orgId} tab="payments" />;
  return (
    <div className="space-y-3">
      <ExportLinks orgId={orgId} query={{ kind: "payments", from: period.from, to: period.to }} />
      {answer.more ? <p className="text-md text-ink">מוצגים 500 התשלומים האחרונים בתקופה. קצרו את התקופה, או ייצאו (עד 5,000).</p> : null}
      {answer.payments.length === 0 ? (
        <p className="text-md text-ink-soft">אין תשלומים בתקופה הזאת.</p>
      ) : (
        <Table caption="תשלומים" hideCaption>
          <thead>
            <tr>
              <Th>תאריך</Th>
              <Th>לקוח</Th>
              <Th>אמצעי</Th>
              <Th className="text-end">סכום</Th>
              <Th>סטטוס</Th>
              <Th>שויך למסמכים</Th>
            </tr>
          </thead>
          <tbody>
            {answer.payments.map((pay) => (
              <Tr key={pay.id}>
                <Td className="whitespace-nowrap">{day(pay.paid_on)}</Td>
                <Td className="min-w-40">{pay.customer?.name ?? ""}</Td>
                <Td className="whitespace-nowrap">
                  {paymentMethodLabel(pay.method)}
                  {pay.reference ? <span className="block text-sm text-ink-soft" dir="ltr">{pay.reference}</span> : null}
                  {pay.cheque_number ? <span className="block text-sm text-ink-soft">{`צ'ק ${pay.cheque_number}${pay.cheque_due_date ? `, פירעון ${day(pay.cheque_due_date)}` : ""}`}</span> : null}
                </Td>
                <Td className="text-end tabular-nums whitespace-nowrap">
                  {formatMoney(pay.amount)}
                  {pay.refunded > 0 ? <span className="block text-sm text-ink-soft">{`הוחזר ${formatMoney(pay.refunded)}`}</span> : null}
                </Td>
                <Td className="whitespace-nowrap">{paymentStatusLabel(pay.status)}</Td>
                <Td className="min-w-40 text-sm">
                  {pay.allocations.map((a) => `${documentTypeLabel(a.document_type)} ${a.document_number ?? ""} (${formatMoney(a.amount)})`).join(", ")}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

async function LedgerTab({ orgId, period, customer }: { orgId: string; period: { from: string; to: string }; customer: string | null }) {
  const customers = await getAccountantCustomers(orgId);
  if (!customers.allowed) return <Refusal reason={customers.reason} orgId={orgId} tab="ledger" />;
  const [kind, id] = (customer ?? "").split(":");
  const picked = (kind === "company" || kind === "contact") && isUuid(id) ? { kind: kind as "company" | "contact", id } : null;
  const raw = picked ? await getAccountantLedger(orgId, picked, period) : null;
  const refusal = raw === null ? null : ledgerRefusal(raw);
  const ledger = raw !== null && refusal === null ? parseLedger(raw) : null;
  const full = ledger && ledger.allowed && !ledger.partial ? ledger : null;

  return (
    <div className="space-y-3">
      <form method="get" className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="tab" value="ledger" />
        <input type="hidden" name="from" value={period.from} />
        <input type="hidden" name="to" value={period.to} />
        <SelectField label="לקוח" name="customer" defaultValue={picked ? `${picked.kind}:${picked.id}` : ""} className="min-w-60">
          <option value="">בחרו לקוח</option>
          {customers.customers.map((c) => (
            <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>
              {`${c.name ?? "לקוח"}${c.tax_id ? ` (${c.tax_id})` : ""}`}
            </option>
          ))}
        </SelectField>
        <button type="submit" className={buttonClasses("secondary", "md")}>
          הצגת כרטסת
        </button>
      </form>
      {customers.more ? <p className="text-md text-ink-soft">מוצגים 2,000 הלקוחות הראשונים לפי שם.</p> : null}
      {refusal && "reason" in refusal ? <Refusal reason={refusal.reason} orgId={orgId} tab="ledger" /> : null}
      {refusal && "notFound" in refusal ? <p className="text-md text-ink">הלקוח לא נמצא בעסק הזה.</p> : null}
      {full && picked ? (
        <>
          <ExportLinks orgId={orgId} query={{ kind: "ledger", from: period.from, to: period.to, customer: `${picked.kind}:${picked.id}` }} />
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-ink-soft">יתרת פתיחה</dt>
              <dd className="text-md font-semibold tabular-nums">{formatMoney(full.opening)}</dd>
            </div>
            <div>
              <dt className="text-ink-soft">יתרה בסוף התקופה</dt>
              <dd className="text-md font-semibold tabular-nums">{formatMoney(full.closing)}</dd>
            </div>
            <div>
              <dt className="text-ink-soft">יתרת חוב פתוחה</dt>
              <dd className="text-md font-semibold tabular-nums">{formatMoney(full.open_debt)}</dd>
            </div>
            <div>
              <dt className="text-ink-soft">יתרת זכות</dt>
              <dd className="text-md font-semibold tabular-nums">{formatMoney(full.credit_balance)}</dd>
            </div>
          </dl>
          {full.truncated ? <p className="text-md text-ink">מוצגות 500 השורות האחרונות בתקופה.</p> : null}
          <Table caption="כרטסת" hideCaption>
            <thead>
              <tr>
                <Th>תאריך</Th>
                <Th>פירוט</Th>
                <Th className="text-end">חובה</Th>
                <Th className="text-end">זכות</Th>
                <Th className="text-end">יתרה</Th>
              </tr>
            </thead>
            <tbody>
              {full.lines.map((line) => {
                const note = lineNote(line);
                return (
                  <Tr key={`${line.kind}-${line.id}`} className={lineMuted(line) ? "text-ink-soft" : undefined}>
                    <Td className="whitespace-nowrap">{day(line.date)}</Td>
                    <Td className="min-w-48">
                      {lineTitle(line)}
                      {note ? <span className="block text-sm text-ink-soft">{note}</span> : null}
                    </Td>
                    <Td className="text-end tabular-nums whitespace-nowrap">{amount(line.debit)}</Td>
                    <Td className="text-end tabular-nums whitespace-nowrap">{amount(line.credit)}</Td>
                    <Td className="text-end tabular-nums whitespace-nowrap">{formatMoney(line.balance)}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </>
      ) : null}
    </div>
  );
}
