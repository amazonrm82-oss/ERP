import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ButtonLink, buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { getExpensesAccess } from "@/features/expenses/access";
import { getProjectsAccess } from "@/features/projects/queries";
import { ExpenseActions, ExpenseCategories, NewExpense, RemoveReceiptButton } from "@/features/expenses/components/expense-forms";
import { monthTitle, parseMonth, shiftMonth } from "@/features/expenses/month";
import { accountantMonthExportPath, expenseProfitPath, expensesPath } from "@/features/expenses/paths";
import { listExpenseCategories, listMonthExpenses, type Expense } from "@/features/expenses/queries";
import { formatBytes, opensInBrowser } from "@/features/files/types";
import { ModuleOff } from "@/features/modules/components/module-off";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { getOrgContext } from "@/features/shell/queries";
import { getTaxSettings } from "@/features/tax/queries";
import { chargesVat } from "@/features/tax/status";
import { formatDate, formatMoney, zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "הוצאות" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<{ month?: string }> };

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";
const day = (value: string) => formatDate(`${value}T12:00:00Z`);
const shekels = (agorot: number) => (agorot / 100).toFixed(2);

function supplierText(expense: Expense): string {
  if (expense.supplierLabel) return expense.supplierLabel;
  if (expense.supplierKind === "company") return "חברה שאינה זמינה";
  if (expense.supplierKind === "contact") return "איש קשר שאינו זמין";
  return "בלי ספק";
}

// EXP-01 (owner, 26 December 2026, answer (903) ג): the business's expenses by month, with receipts, a category, a supplier
// and a deal. Shown while the plan has `expenses` and the module is on, to whoever sees costs.
export default async function ExpensesPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const { month: monthParam } = await searchParams;
  const [context, access] = await Promise.all([getOrgContext(orgId), getExpensesAccess(orgId)]);
  if (!access.inPlan) notFound();
  if (!access.on) {
    return (
      <>
        <PageHeader title="הוצאות" />
        <ModuleOff orgId={orgId} title="מודול ההוצאות" canChange={access.categoryAdmin} />
      </>
    );
  }
  if (!access.seesCosts) {
    return (
      <>
        <PageHeader title="הוצאות" />
        <LockedState title="אין גישה להוצאות" description="הוצאות רואים ורושמים בעלים, מנהלי מערכת, מנהלים ומי שקיבל הרשאה לראות עלויות." />
      </>
    );
  }
  const mayExport = canExport(context.role, await getMyPermissions(orgId));
  const today = zoneDate(new Date(), context.org.timeZone);
  const month = parseMonth(monthParam) ?? today.slice(0, 7);
  const [categories, tax] = await Promise.all([listExpenseCategories(orgId), getTaxSettings(orgId)]);
  const { expenses, complete } = await listMonthExpenses(orgId, month, categories);
  const charges = chargesVat(tax.vatStatus, tax.otherChargesVat);
  // PRJ-06: an expense may belong to a project while the business uses projects
  const projectsOn = (await getProjectsAccess(orgId)).on;
  const categoryOptions = categories.map((c) => ({ id: c.id, name: c.name, isActive: c.isActive }));
  const total = expenses.reduce((sum, e) => sum + e.amountAgorot, 0);
  const vat = expenses.reduce((sum, e) => sum + e.vatAgorot, 0);
  const counts: Record<string, number> = {};
  for (const expense of expenses) if (expense.categoryId) counts[expense.categoryId] = (counts[expense.categoryId] ?? 0) + 1;
  const defaults = { spent_on: month === today.slice(0, 7) ? today : `${month}-01`, vat_mode: charges === false ? "none" : "included", supplier_kind: "name", projects_on: projectsOn ? "1" : "" };

  return (
    <>
      <PageHeader
        title="הוצאות"
        description="ההוצאות של העסק עם הקבלות, לפי חודש. הוצאה ששויכה לעסקה נספרת ברווחיות שלה."
        actions={
          <span className="flex flex-wrap gap-2">
            {access.writer ? <NewExpense orgId={orgId} categories={categoryOptions} defaults={defaults} /> : null}
            {/* EXP-03: the month's documents, payments and expenses in one Excel file, for whoever may export */}
            {mayExport ? (
              <a href={accountantMonthExportPath(orgId, month)} className={buttonClasses("secondary", "md")} download>
                קובץ לרואה החשבון
              </a>
            ) : null}
            {/* EXP-02 */}
            <ButtonLink href={expenseProfitPath(orgId)} variant="secondary">
              רווחיות עסקאות
            </ButtonLink>
          </span>
        }
      />
      <div className="space-y-5">
        {!context.canWrite ? <p className="text-md text-ink-soft">העסק במצב קריאה בלבד, ולכן אי אפשר לרשום הוצאות.</p> : null}
        <nav aria-label="בחירת חודש" className="flex flex-wrap items-center justify-between gap-2">
          <Link href={expensesPath(orgId, shiftMonth(month, -1))} className={linkClass}>
            החודש הקודם
          </Link>
          <h2 className="text-lg font-semibold">{monthTitle(month)}</h2>
          <Link href={expensesPath(orgId, shiftMonth(month, 1))} className={linkClass}>
            החודש הבא
          </Link>
        </nav>
        <Card aria-labelledby="expenses-totals">
          <CardHeader id="expenses-totals" title="סיכום החודש" />
          <CardBody>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <dt className="text-sm text-ink-soft">הוצאות</dt>
                <dd className="text-lg font-semibold">{expenses.length}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-soft">סך הכול ששולם</dt>
                <dd className="text-lg font-semibold">{formatMoney(total)}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-soft">{'מתוכו מע"מ'}</dt>
                <dd className="text-lg font-semibold">{formatMoney(vat)}</dd>
              </div>
            </dl>
            {!complete ? <p className="mt-3 text-sm text-ink-soft">בחודש הזה יותר הוצאות ממה שאפשר להציג בבת אחת; הסיכום חלקי.</p> : null}
          </CardBody>
        </Card>
        {expenses.length === 0 ? (
          <EmptyState title="אין הוצאות בחודש הזה" description={access.writer ? "רשמו הוצאה וצרפו את הקבלה, ישר מהטלפון." : "עוד לא נרשמו הוצאות בחודש הזה."} />
        ) : (
          <Card aria-labelledby="expenses-list">
            <CardHeader id="expenses-list" title="ההוצאות" />
            <ul className="divide-y divide-line">
              {expenses.map((expense) => {
                const label = `${supplierText(expense)} ${day(expense.spentOn)}`;
                return (
                  <li key={expense.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                    <div className="min-w-0 space-y-1">
                      <p className="flex flex-wrap items-baseline gap-x-3">
                        <span className="font-medium text-ink break-words">{supplierText(expense)}</span>
                        <span className="font-semibold">{formatMoney(expense.amountAgorot)}</span>
                        {expense.vatAgorot > 0 ? <span className="text-sm text-ink-soft">{`כולל מע"מ ${formatMoney(expense.vatAgorot)}`}</span> : null}
                      </p>
                      <p className="text-sm text-ink-soft">
                        {day(expense.spentOn)}
                        {expense.categoryName ? ` · ${expense.categoryName}` : ""}
                        {expense.reference ? ` · מסמך ${expense.reference}` : ""}
                      </p>
                      {expense.dealId ? (
                        <p className="text-sm">
                          {"עסקה: "}
                          <Link href={`/o/${orgId}/deals/${expense.dealId}`} className={linkClass}>
                            {expense.dealName ?? "עסקה"}
                          </Link>
                        </p>
                      ) : null}
                      {expense.projectId ? (
                        <p className="text-sm">
                          {"פרויקט: "}
                          <Link href={`/o/${orgId}/projects/${expense.projectId}`} className={linkClass}>
                            {expense.projectName ?? "פרויקט"}
                          </Link>
                        </p>
                      ) : null}
                      {expense.description ? <p className="text-sm text-ink-soft break-words">{expense.description}</p> : null}
                      {expense.receipts.length > 0 ? (
                        <ul className="space-y-1">
                          {expense.receipts.map((receipt) => (
                            <li key={receipt.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                              <span className="text-ink-soft break-all">
                                {receipt.name} · <span dir="ltr">{formatBytes(receipt.sizeBytes)}</span>
                                {receipt.waiting ? " · ההעלאה לא הושלמה" : ""}
                              </span>
                              {!receipt.waiting && opensInBrowser(receipt.mimeType) ? (
                                <a href={`/o/${orgId}/files/${receipt.id}?view=1`} target="_blank" rel="noopener" className={linkClass}>
                                  פתיחה
                                  <span className="sr-only"> (נפתח בחלון חדש)</span>
                                </a>
                              ) : null}
                              {!receipt.waiting ? (
                                <a href={`/o/${orgId}/files/${receipt.id}`} className={linkClass}>
                                  הורדה
                                </a>
                              ) : null}
                              {access.writer ? <RemoveReceiptButton orgId={orgId} fileId={receipt.id} name={receipt.name} /> : null}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-ink-soft">אין קבלה.</p>
                      )}
                    </div>
                    {access.writer ? (
                      <ExpenseActions
                        orgId={orgId}
                        expenseId={expense.id}
                        label={label}
                        categories={categoryOptions}
                        values={{
                          spent_on: expense.spentOn,
                          amount: shekels(expense.amountAgorot),
                          vat_mode: "manual",
                          vat: shekels(expense.vatAgorot),
                          category_id: expense.categoryId ?? "",
                          supplier_kind: expense.supplierKind,
                          supplier_company_id: expense.supplierCompanyId ?? "",
                          supplier_company_id__label: expense.supplierKind === "company" ? (expense.supplierLabel ?? "") : "",
                          supplier_contact_id: expense.supplierContactId ?? "",
                          supplier_contact_id__label: expense.supplierKind === "contact" ? (expense.supplierLabel ?? "") : "",
                          supplier_name: expense.supplierKind === "name" ? (expense.supplierLabel ?? "") : "",
                          deal_id: expense.dealId ?? "",
                          deal_id__label: expense.dealName ?? "",
                          project_id: expense.projectId ?? "",
                          project_id__label: expense.projectName ?? "",
                          projects_on: projectsOn ? "1" : "",
                          description: expense.description ?? "",
                          reference: expense.reference ?? "",
                        }}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
        {access.categoryAdmin ? (
          <Card aria-labelledby="expense-categories">
            <CardHeader id="expense-categories" title="קטגוריות הוצאה" />
            <CardBody>
              <ExpenseCategories orgId={orgId} categories={categoryOptions} counts={counts} />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
