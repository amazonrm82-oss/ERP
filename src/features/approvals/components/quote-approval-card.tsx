import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextLink } from "@/components/ui/text-link";
import { listMembers } from "@/features/settings/queries";
import { formatDateTime, formatMoney } from "@/lib/format";

import { withdrawApprovalAction } from "../actions";
import { approverText, percentText, REQUEST_STATUS_LABELS, ruleConditionText, type ApprovalStep } from "../model";
import { approvalsPath, type SubjectType } from "../paths";
import { getSubjectApprovalState } from "../queries";
import { DecideApprovalForm, RequestApprovalForm } from "./approval-forms";

// what each subject's card says (owner (572) ב, (574) א)
// (APR-01 credits have no card: a credit is asked for from its own save)
const TEXTS: Record<Exclude<SubjectType, "credit">, { title: string; blocked: string; approved: string; amount: string }> = {
  quote: {
    title: "אישור לפני שליחה",
    blocked: "אי אפשר לסמן את ההצעה כנשלחה לפני שהיא מאושרת:",
    approved: "אושרה לשליחה",
    amount: "סכום לפני מע\"מ, כולל שורות רשות",
  },
  order: {
    title: "אישור הנחה בהזמנה",
    blocked: "אי אפשר לאשר את ההזמנה לפני שההנחה מאושרת:",
    approved: "ההנחה אושרה",
    amount: "סכום לפני מע\"מ",
  },
  deal: {
    title: "אישור הנחה",
    blocked: "אי אפשר לסגור כזכייה, או ליצור הזמנה, לפני שההנחה מאושרת:",
    approved: "ההנחה אושרה",
    amount: "סכום לפני מע\"מ",
  },
  price_list: {
    title: "אישור מחירון",
    blocked: "עד שהמחירון מאושר, שורות שמתומחרות ממנו נחשבות הנחה מול מחיר הקטלוג:",
    approved: "המחירון אושר",
    amount: "",
  },
};

function StepList({ steps, names, done }: { steps: ApprovalStep[]; names: Map<string, string>; done: boolean }) {
  return (
    <ul className="space-y-1 text-sm text-ink-soft">
      {steps.map((step) => (
        <li key={step.ruleId} className="break-words">
          {ruleConditionText(step)} · מי מאשר: {approverText(step, names)}
          {done && step.approvedBy ? <> · אושר על ידי {names.get(step.approvedBy) ?? "משתמש"}</> : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * APR-02 / DSC-02 / QUO-20 (and owner (572) ב, (574) א for orders and deals): whether the subject needs an approval, the
 * latest request and its answer, and the buttons of whoever may ask, withdraw or decide. Nothing when the subject has
 * nothing to do with approvals for this person.
 */
export async function ApprovalCard({ orgId, type, id }: { orgId: string; type: Exclude<SubjectType, "credit">; id: string }) {
  const state = await getSubjectApprovalState(orgId, type, id);
  if (!state) return null;
  const texts = TEXTS[type];
  const request = state.request;
  const open = state.status === "draft";
  if (!request && !(open && (state.needed || (type === "price_list" && state.key)))) return null;
  const members = await listMembers(orgId);
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const pending = request?.status === "pending";
  const canAsk = state.key && state.editable && state.needed && !state.approved && !pending;
  const titleId = `${type}-approval-title`;

  return (
    <Card aria-labelledby={titleId}>
      <CardHeader id={titleId} title={texts.title} />
      <CardBody className="space-y-3">
        {open ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {state.needed ? (
              state.approved ? <Badge tone="success">{texts.approved}</Badge> : <Badge tone="warning">נדרש אישור</Badge>
            ) : (
              <Badge>לא נדרש אישור</Badge>
            )}
            <span className="text-ink-soft">
              {type === "price_list" ? (
                <>ההנחה הגדולה במחירון מול מחיר הקטלוג: {percentText(state.discountBp)}</>
              ) : (
                <>
                  הנחה כוללת: {percentText(state.discountBp)} {state.belowList ? " (כולל מחיר מתחת למחיר בקטלוג)" : ""} · {texts.amount}: {formatMoney(state.amountAgorot)}
                </>
              )}
            </span>
          </div>
        ) : null}
        {open && state.needed && !state.approved ? (
          <div className="space-y-1">
            <p className="text-sm text-ink">{texts.blocked}</p>
            <StepList steps={state.steps} names={names} done={false} />
          </div>
        ) : null}

        {request ? (
          <div className="space-y-2 rounded-md border border-line p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={request.status === "approved" ? "success" : request.status === "pending" ? "warning" : "neutral"}>
                {REQUEST_STATUS_LABELS[request.status] ?? request.status}
              </Badge>
              <span className="text-ink-soft">
                בקשה של {request.requestedBy ? (names.get(request.requestedBy) ?? "משתמש") : "משתמש"} מ-{formatDateTime(request.createdAt)}
              </span>
            </div>
            {request.customerChange ? (
              <p className="text-sm text-ink">
                {request.status === "approved" ? "בקשה להחלפת הלקוח: אושרה. אפשר לשמור את הלקוח החדש." : "בקשה להחלפת הלקוח."}
              </p>
            ) : null}
            {request.note ? <p className="break-words text-sm text-ink">הערה: {request.note}</p> : null}
            <StepList steps={request.steps} names={names} done />
            {request.decisionNote ? (
              <p className="break-words text-sm text-ink">
                {request.status === "declined" ? "סיבת הדחייה" : "הערת המאשר"}: {request.decisionNote}
              </p>
            ) : null}
            {request.changed && (request.status === "approved" || pending) && open ? (
              <p className="text-sm text-ink">המחירים השתנו אחרי הבקשה, ולכן האישור לא תקף להם. צריך לבקש אישור מחדש.</p>
            ) : null}
            {pending && (request.mine || state.editable) ? (
              <ActionButton action={withdrawApprovalAction.bind(null, orgId, request.id, type, id)} pendingText="מבטלים…" variant="ghost" confirm="לבטל את בקשת האישור?">
                ביטול הבקשה
              </ActionButton>
            ) : null}
          </div>
        ) : null}

        {pending && state.canDecide && request ? <DecideApprovalForm orgId={orgId} requestId={request.id} subject={{ type, id }} /> : null}
        {canAsk ? <RequestApprovalForm orgId={orgId} type={type} subjectId={id} /> : null}
        <p className="text-sm">
          <TextLink href={approvalsPath(orgId)}>כל בקשות האישור</TextLink>
        </p>
      </CardBody>
    </Card>
  );
}

/** The quote screen's card (021421). */
export function QuoteApprovalCard({ orgId, quoteId }: { orgId: string; quoteId: string }) {
  return <ApprovalCard orgId={orgId} type="quote" id={quoteId} />;
}
