import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { BackIcon } from "@/components/ui/icons";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { Wordmark } from "@/components/wordmark";
import { ACCOUNTANT_REASONS, ACCOUNTANT_REASON_TEXT, DOCUMENT_STATE_LABELS, documentStatusLabel, documentTypeLabel, paymentMethodLabel } from "@/features/accountant/model";
import { accountantFilePath, accountantOrgPath } from "@/features/accountant/paths";
import { SignOutButton } from "@/features/auth/components/sign-out-button";
import { requireAgreement } from "@/features/legal/queries";
import { requireUser } from "@/lib/auth";
import { must } from "@/lib/db-read";
import { formatDate, formatMoney } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "מסמך" };

type Props = { params: Promise<{ orgId: string; documentId: string }> };

const money = z.coerce.number().int();
const detailSchema = z.union([
  z.object({ allowed: z.literal(false), reason: z.enum(ACCOUNTANT_REASONS) }),
  z.object({ allowed: z.literal(true), found: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    found: z.literal(true),
    document: z.object({
      type: z.string(),
      number: z.string().nullable(),
      date: z.string(),
      due_date: z.string().nullable(),
      amount: money,
      net: money.nullable(),
      vat: money.nullable(),
      status: z.string(),
      cancel_reason: z.string().nullable(),
      credit_reason: z.string().nullable(),
      allocation_number: z.string().nullable(),
      proforma_number: z.string().nullable(),
      original_number: z.string().nullable(),
      customer: z.object({ name: z.string().nullable(), tax_id: z.string().nullable() }).nullable(),
    }),
    state: z.object({ state: z.string().nullable().optional(), balance: money.nullable().optional() }).nullable(),
    lines: z.array(z.object({ description: z.string(), quantity: z.coerce.number(), unit_price: money, discount: money, vat_exempt: z.boolean(), total: money })),
    files: z.array(z.object({ id: z.string(), name: z.string(), mime_type: z.string(), size_bytes: z.coerce.number(), created_at: z.string() })),
    allocations: z.array(z.object({ paid_on: z.string(), method: z.string(), reference: z.string().nullable(), amount: money })),
  }),
]);

const day = (iso: string) => formatDate(`${iso}T12:00:00Z`);

/** CHN-03: one document as the accountant sees it: its facts, lines, the names of its files and the payments allocated to it. */
export default async function AccountantDocumentPage({ params }: Props) {
  const { orgId, documentId } = await params;
  if (!isUuid(orgId) || !isUuid(documentId)) notFound();
  await requireUser();
  await requireAgreement(`/accountant/${orgId}/documents/${documentId}`);
  const supabase = await createClient();
  const answer = detailSchema.parse(must(await supabase.rpc("accountant_document", { p_org: orgId, p_document: documentId }), "accountant document"));
  if (answer.allowed && !answer.found) notFound();

  return (
    <div className="min-h-dvh bg-surface">
      <header className="flex items-center justify-between px-5 py-4 sm:px-10">
        <Wordmark className="h-7" />
        <SignOutButton />
      </header>
      <main className="mx-auto w-full max-w-3xl space-y-4 px-4 pt-2 pb-16 sm:px-6">
        <Link href={accountantOrgPath(orgId)} className="inline-flex min-h-11 items-center gap-1 text-md text-ink-soft hover:text-ink">
          <BackIcon className="size-4" />
          לרשימת המסמכים
        </Link>
        {!answer.allowed ? (
          <Card>
            <CardBody className="space-y-2">
              <p className="text-md text-ink">{ACCOUNTANT_REASON_TEXT[answer.reason]}</p>
              {answer.reason === "mfa" ? (
                <Link href={`${paths.loginMfa}?next=${encodeURIComponent(`/accountant/${orgId}/documents/${documentId}`)}`} className={buttonClasses("primary", "sm")}>
                  כניסה עם אימות דו-שלבי
                </Link>
              ) : null}
            </CardBody>
          </Card>
        ) : answer.found ? (
          <>
            <h1 className="text-2xl font-semibold">{`${documentTypeLabel(answer.document.type)}${answer.document.number ? ` ${answer.document.number}` : ""}`}</h1>
            <Card>
              <CardBody>
                <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-ink-soft">תאריך</dt>
                    <dd className="text-md">{day(answer.document.date)}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-soft">לקוח</dt>
                    <dd className="text-md break-words">
                      {answer.document.customer?.name ?? ""}
                      {answer.document.customer?.tax_id ? <span className="block text-ink-soft" dir="ltr">{answer.document.customer.tax_id}</span> : null}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-soft">סה&quot;כ</dt>
                    <dd className="text-md tabular-nums">{formatMoney(answer.document.amount)}</dd>
                  </div>
                  {answer.document.net !== null ? (
                    <div>
                      <dt className="text-ink-soft">לפני מע&quot;מ / מע&quot;מ</dt>
                      <dd className="text-md tabular-nums">{`${formatMoney(answer.document.net)} / ${formatMoney(answer.document.vat ?? 0)}`}</dd>
                    </div>
                  ) : null}
                  {answer.document.due_date ? (
                    <div>
                      <dt className="text-ink-soft">לתשלום עד</dt>
                      <dd className="text-md">{day(answer.document.due_date)}</dd>
                    </div>
                  ) : null}
                  {answer.document.allocation_number ? (
                    <div>
                      <dt className="text-ink-soft">מספר הקצאה</dt>
                      <dd className="text-md" dir="ltr">{answer.document.allocation_number}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="text-ink-soft">סטטוס</dt>
                    <dd className="text-md">
                      {documentStatusLabel(answer.document.status)}
                      {answer.state?.state && DOCUMENT_STATE_LABELS[answer.state.state] ? ` · ${DOCUMENT_STATE_LABELS[answer.state.state]}` : ""}
                    </dd>
                  </div>
                  {answer.document.proforma_number ? (
                    <div>
                      <dt className="text-ink-soft">חשבון עסקה</dt>
                      <dd className="text-md">{answer.document.proforma_number}</dd>
                    </div>
                  ) : null}
                  {answer.document.original_number ? (
                    <div>
                      <dt className="text-ink-soft">מסמך מקורי</dt>
                      <dd className="text-md">{answer.document.original_number}</dd>
                    </div>
                  ) : null}
                </dl>
                {answer.document.cancel_reason ? <p className="mt-3 text-md">{`סיבת ביטול: ${answer.document.cancel_reason}`}</p> : null}
                {answer.document.credit_reason ? <p className="mt-3 text-md">{`סיבת הזיכוי: ${answer.document.credit_reason}`}</p> : null}
              </CardBody>
            </Card>
            {answer.lines.length > 0 ? (
              <Table caption="שורות המסמך">
                <thead>
                  <tr>
                    <Th>תיאור</Th>
                    <Th className="text-end">כמות</Th>
                    <Th className="text-end">מחיר</Th>
                    <Th className="text-end">סה&quot;כ</Th>
                  </tr>
                </thead>
                <tbody>
                  {answer.lines.map((line, index) => (
                    <Tr key={index}>
                      <Td className="min-w-48">
                        {line.description}
                        {line.vat_exempt ? <span className="block text-sm text-ink-soft">פטור ממע&quot;מ</span> : null}
                      </Td>
                      <Td className="text-end tabular-nums">{line.quantity}</Td>
                      <Td className="text-end tabular-nums whitespace-nowrap">{formatMoney(line.unit_price)}</Td>
                      <Td className="text-end tabular-nums whitespace-nowrap">{formatMoney(line.total)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : null}
            {answer.allocations.length > 0 ? (
              <Card aria-labelledby="doc-allocations">
                <CardHeader id="doc-allocations" title="תשלומים ששויכו" />
                <CardBody>
                  <ul className="space-y-1 text-md">
                    {answer.allocations.map((a, index) => (
                      <li key={index}>{`${day(a.paid_on)} · ${paymentMethodLabel(a.method)}${a.reference ? ` · ${a.reference}` : ""} · ${formatMoney(a.amount)}`}</li>
                    ))}
                  </ul>
                </CardBody>
              </Card>
            ) : null}
            {answer.files.length > 0 ? (
              <Card aria-labelledby="doc-files">
                <CardHeader id="doc-files" title="קבצים מצורפים" />
                <CardBody className="space-y-2">
                  <ul className="space-y-1 text-md">
                    {answer.files.map((file) => (
                      <li key={file.id} className="break-all">
                        {/* owner (828) ב: a one-minute signed link, each download logged in the business's access log */}
                        <a className="text-accent-strong underline underline-offset-4" href={accountantFilePath(orgId, file.id)}>
                          {file.name}
                        </a>
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm text-ink-soft">כל הורדה נרשמת ביומן הגישה של העסק.</p>
                </CardBody>
              </Card>
            ) : null}
          </>
        ) : null}
      </main>
    </div>
  );
}
