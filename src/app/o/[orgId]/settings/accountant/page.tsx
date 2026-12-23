import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { LockIcon } from "@/components/ui/icons";
import { InviteAccountantForm } from "@/features/accountant/components/invite-form";
import { ResendAccountantEmailButton } from "@/features/accountant/components/resend-email-button";
import { RevokeAccountantButton } from "@/features/accountant/components/revoke-button";
import { GRANT_REASON_LABELS, grantState, INVITE_EMAIL_STATE_TEXT } from "@/features/accountant/model";
import { getAccountantInviteEmailStatus, listAccountantGrants } from "@/features/accountant/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "רואה חשבון" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * CHN-03: the business's one accountant. The owner invites by the accountant's sign-in email; the accountant accepts with
 * two-step verification and then reads documents, payments and the ledger (and exports them), never leads, deals or tasks.
 * Free, takes no seat. Owners and admins see the grant and its last use, and revoke it; every read is in the audit log.
 */
export default async function AccountantSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const admin = context.role === "owner" || context.role === "admin";
  if (!admin) {
    return (
      <Card>
        <CardBody>
          <p className="text-md text-ink-soft">את הגישה של רואה החשבון מנהלים בעלי העסק ומנהלי מערכת.</p>
        </CardBody>
      </Card>
    );
  }
  const [grants, inPlan, emails] = await Promise.all([
    listAccountantGrants(orgId),
    orgHasFeature(orgId, "accountant_access"),
    getAccountantInviteEmailStatus(orgId),
  ]);
  const live = grants.find((g) => g.revoked_at === null && grantState(g) !== "expired") ?? null;
  const canInvite = context.role === "owner" && context.canWrite && inPlan && live === null;

  return (
    <div className="space-y-4">
      <Card aria-labelledby="accountant-title">
        <CardHeader id="accountant-title" title="רואה חשבון" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>
            רואה החשבון של העסק מקבל גישת קריאה למסמכים, לתשלומים ולכרטסת הלקוחות, ויכול לייצא אותם. הוא לא רואה לידים, עסקאות,
            משימות או הערות, לא משנה כלום, ולא תופס מושב בחבילה.
          </p>
          <p>רואה החשבון נכנס רק עם אימות דו-שלבי. כל צפייה וכל ייצוא שלו נרשמים ביומן הביקורת של העסק.</p>
          {!inPlan ? <p className="text-ink">חשבון רואה חשבון כלול מחבילה בסיסית. בלי החבילה אפשר רק לבטל גישה קיימת.</p> : null}
          {context.role !== "owner" ? <p>רק בעל העסק מזמין רואה חשבון.</p> : null}
        </CardBody>
      </Card>

      {canInvite ? (
        <Card aria-labelledby="accountant-invite-title">
          <CardHeader id="accountant-invite-title" title="הזמנת רואה חשבון" />
          <CardBody>
            <InviteAccountantForm orgId={orgId} />
          </CardBody>
        </Card>
      ) : null}

      <Card>
        {grants.length === 0 ? (
          <EmptyState title="עוד לא הוזמן רואה חשבון" icon={<LockIcon />} compact />
        ) : (
          <ul className="divide-y divide-line">
            {grants.map((grant) => {
              const state = grantState(grant);
              const email = state === "pending" ? emails.find((e) => e.access_id === grant.id) ?? null : null;
              const canResend = state === "pending" && context.role === "owner" && context.canWrite;
              return (
                <li key={grant.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      <span dir="ltr" className="break-all">
                        {grant.email}
                      </span>
                      {state === "active" ? <Badge tone="success">פעיל</Badge> : null}
                      {state === "pending" ? <Badge tone="warning">ממתין לאישור</Badge> : null}
                      {state === "expired" ? <Badge tone="neutral">ההזמנה פגה</Badge> : null}
                      {state === "ended" ? <Badge tone="neutral">{GRANT_REASON_LABELS[grant.revoked_reason ?? "manual"] ?? "הסתיים"}</Badge> : null}
                    </p>
                    <p className="text-sm text-ink-soft">
                      {`הוזמן ב-${formatDate(grant.invited_at)}`}
                      {grant.accepted_at ? ` · אושר ב-${formatDate(grant.accepted_at)}` : ""}
                      {state === "pending" ? ` · בתוקף עד ${formatDate(grant.invite_expires_at)}` : ""}
                      {grant.revoked_at ? ` · הסתיים ב-${formatDate(grant.revoked_at)}` : ""}
                    </p>
                    {email ? <p className="text-sm text-ink-soft">{INVITE_EMAIL_STATE_TEXT[email.state]}</p> : null}
                    {grant.accepted_at ? (
                      <p className="text-sm text-ink">
                        {"אושר בחשבון: "}
                        {grant.accepted_name ? `${grant.accepted_name} · ` : ""}
                        <span dir="ltr" className="break-all">
                          {grant.accepted_email ?? grant.email}
                        </span>
                      </p>
                    ) : null}
                    {grant.accepted_at ? (
                      <p className="text-sm text-ink-soft">{grant.last_used_at ? `שימוש אחרון: ${formatDateTime(grant.last_used_at)}` : "לא נעשה שימוש"}</p>
                    ) : null}
                  </div>
                  {state === "active" || state === "pending" ? (
                    <span className="flex flex-wrap items-start gap-2">
                      {canResend ? <ResendAccountantEmailButton orgId={orgId} grantId={grant.id} sent={email !== null && email.state !== "none"} /> : null}
                      <RevokeAccountantButton orgId={orgId} grantId={grant.id} pending={state === "pending"} />
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
