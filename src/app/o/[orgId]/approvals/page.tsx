import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CheckSquareIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { TextLink } from "@/components/ui/text-link";
import { DecideApprovalForm } from "@/features/approvals/components/approval-forms";
import { approverText, percentText, REQUEST_STATUS_LABELS, ruleConditionText } from "@/features/approvals/model";
import { approvalRulesPath } from "@/features/approvals/paths";
import { getApprovalInbox } from "@/features/approvals/queries";
import { subjectPath, type SubjectType } from "@/features/approvals/paths";
import { listMembers } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDateTime, formatMoney } from "@/lib/format";

export const metadata: Metadata = { title: "אישורים" };

// what each request is about (owner (572) ב)
const SUBJECT_LABELS: Record<SubjectType, string> = {
  quote: "הצעת מחיר",
  order: "הזמנה",
  deal: "הנחה לפני סגירה",
  price_list: "מחירון",
  // APR-01 credits (owner (570))
  credit: "זיכוי",
};

/**
 * The amounts line: a credit's amount before VAT (owner (1060) ב) and, for an approver, the customer's 30-day total (owner
 * (1062) ג); else the discount and the net before VAT.
 */
function amountsText(item: { subjectType: SubjectType; discountBp: number | null; amountAgorot: number | null; creditTotalAgorot?: number | null }): string {
  if (item.subjectType === "credit") {
    const total = item.creditTotalAgorot ?? null;
    return `סכום הזיכוי לפני מע"מ: ${formatMoney(item.amountAgorot ?? 0)}${total !== null ? ` · סה"כ זיכויים ללקוח ב-30 יום: ${formatMoney(total)}` : ""}`;
  }
  return `הנחה כוללת: ${percentText(item.discountBp ?? 0)} · סכום לפני מע"מ, כולל שורות רשות: ${formatMoney(item.amountAgorot ?? 0)}`;
}

type Props = { params: Promise<{ orgId: string }> };

/**
 * APR-02: the quotes waiting for my approval (approve, or decline with a reason; one column on a phone), and the
 * requests I made in the last 30 days with their answers. The database decides who may answer what.
 */
export default async function ApprovalsPage({ params }: Props) {
  const { orgId } = await params;
  await getOrgContext(orgId);
  const [inbox, members] = await Promise.all([getApprovalInbox(orgId), listMembers(orgId)]);
  const names = new Map(members.map((member) => [member.userId, member.name]));

  return (
    <>
      <PageHeader title="אישורים" description="הנחות בהצעות מחיר, בהזמנות ולפני סגירה כזכייה, וזיכויים, שמחכים לאישור שלכם, והבקשות ששלחתם." />
      <div className="space-y-4">
        <Card aria-labelledby="approvals-waiting">
          <CardHeader id="approvals-waiting" title="מחכות לאישור שלי" />
          {inbox.waiting.length === 0 ? (
            <EmptyState compact kind="done" icon={<CheckSquareIcon />} title="אין בקשות שמחכות לכם" description="כשמישהו יבקש מכם אישור הנחה, תקבלו התראה והבקשה תופיע כאן." />
          ) : (
            <ol className="divide-y divide-line border-t border-line">
              {inbox.waiting.map((item) => (
                <li key={item.id} className="space-y-3 px-4 py-3 sm:px-5">
                  <div className="space-y-1">
                    <p className="break-words text-md font-medium text-ink">
                      {item.title !== null ? <TextLink href={subjectPath(orgId, { type: item.subjectType, id: item.subjectId, creditTarget: item.creditTarget })}>{SUBJECT_LABELS[item.subjectType]}: {item.title}</TextLink> : `${SUBJECT_LABELS[item.subjectType]} שאין לכם גישה אליה`}
                    </p>
                    <p className="text-sm text-ink-soft">
                      {item.requesterName ?? "משתמש"} · {formatDateTime(item.createdAt)}
                    </p>
                    <p className="text-sm text-ink">{amountsText(item)}</p>
                    <ul className="space-y-0.5 text-sm text-ink-soft">
                      {item.steps.map((step) => (
                        <li key={step.ruleId} className="break-words">
                          {ruleConditionText(step)} · מי מאשר: {approverText(step, names)}
                          {step.approvedBy ? <> · אושר על ידי {names.get(step.approvedBy) ?? "משתמש"}</> : null}
                        </li>
                      ))}
                    </ul>
                    {item.customerChange ? (
                      <p className="break-words text-sm text-ink">
                        בקשה להחלפת הלקוח אחרי זכייה{item.customerChange.name ? ` ל${item.customerChange.name}` : ""}. ההנחה מחושבת מול המחירים של הלקוח החדש.
                      </p>
                    ) : null}
                    {item.note ? <p className="break-words text-sm text-ink">הערה: {item.note}</p> : null}
                    {item.changed ? (
                      <p className="text-sm text-ink">
                        {item.subjectType === "credit"
                          ? "המסמך שביקשו לזכות בוטל אחרי הבקשה. תשובה עליה תבטל את הבקשה."
                          : "ההצעה השתנתה אחרי הבקשה. תשובה עליה תבטל את הבקשה, ומי שביקש יצטרך לבקש שוב."}
                      </p>
                    ) : null}
                  </div>
                  <DecideApprovalForm
                    orgId={orgId}
                    requestId={item.id}
                    // APR-01 credits: a credit request has no page of its own to refresh
                    subject={item.subjectType === "credit" ? null : { type: item.subjectType, id: item.subjectId }}
                  />
                </li>
              ))}
            </ol>
          )}
        </Card>

        <Card aria-labelledby="approvals-mine">
          <CardHeader id="approvals-mine" title="הבקשות שלי" />
          {inbox.mine.length === 0 ? (
            <CardBody>
              <p className="text-sm text-ink-soft">לא ביקשתם אישור ב-30 הימים האחרונים.</p>
            </CardBody>
          ) : (
            <ol className="divide-y divide-line border-t border-line">
              {inbox.mine.map((item) => (
                <li key={item.id} className="space-y-1 px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="break-words text-md font-medium text-ink">
                      {item.title !== null ? <TextLink href={subjectPath(orgId, { type: item.subjectType, id: item.subjectId, creditTarget: item.creditTarget })}>{SUBJECT_LABELS[item.subjectType]}: {item.title}</TextLink> : `${SUBJECT_LABELS[item.subjectType]} שאין לכם גישה אליה`}
                    </p>
                    <Badge tone={item.status === "approved" ? "success" : item.status === "pending" ? "warning" : "neutral"}>
                      {REQUEST_STATUS_LABELS[item.status] ?? item.status}
                    </Badge>
                  </div>
                  <p className="text-sm text-ink-soft">
                    {formatDateTime(item.createdAt)} · {amountsText(item)}
                  </p>
                  {item.decisionNote ? <p className="break-words text-sm text-ink">{item.status === "declined" ? "סיבת הדחייה" : "הערת המאשר"}: {item.decisionNote}</p> : null}
                </li>
              ))}
            </ol>
          )}
        </Card>

        <p className="text-sm">
          <TextLink href={approvalRulesPath(orgId)}>כללי האישור של העסק</TextLink>
        </p>
      </div>
    </>
  );
}
