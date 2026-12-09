import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { LockIcon } from "@/components/ui/icons";
import { ApiKeyId } from "@/features/api-keys/components/key-id";
import { NewApiKeyForm } from "@/features/api-keys/components/new-key-form";
import { RevokeApiKeyButton } from "@/features/api-keys/components/revoke-key-button";
import { API_KEYS_LIVE_MAX, apiKeyState, REVOKED_REASON_LABELS, scopeText, type ApiKey } from "@/features/api-keys/model";
import { listApiKeys } from "@/features/api-keys/queries";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, formatDateTime } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "מפתחות API" };

type Props = { params: Promise<{ orgId: string }> };

function stateBadge(key: ApiKey) {
  const state = apiKeyState(key);
  if (state === "revoked") return <Badge tone="danger">{REVOKED_REASON_LABELS[key.revokedReason ?? "manual"] ?? "בוטל"}</Badge>;
  if (state === "expired") return <Badge tone="warning">פג תוקף</Badge>;
  return <Badge tone="success">פעיל</Badge>;
}

/**
 * API-01: the business's API keys. Owners and admins of a writable business whose plan holds `api_access` make keys for
 * themselves (owner (639) א) and see every key; a member sees their own. The token is shown once; only its hash is kept.
 * A live key works now: it reads and writes through the public API (`/api/v1/...`, API-02..API-05) with its member's own
 * rights, narrowed by its scope; the developer docs are at `/developers` (RVW-174).
 */
export default async function ApiKeysPage({ params }: Props) {
  const { orgId } = await params;
  const [context, keys, members, inPlan] = await Promise.all([getOrgContext(orgId), listApiKeys(orgId), listMembers(orgId), orgHasFeature(orgId, "api_access")]);
  const admin = context.role === "owner" || context.role === "admin";
  const canCreate = admin && context.canWrite && inPlan;
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const live = keys.filter((key) => apiKeyState(key) === "active").length;

  return (
    <div className="space-y-4">
      <Card aria-labelledby="api-keys-title">
        <CardHeader id="api-keys-title" title="מפתחות API" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>
            מפתח API מאפשר למערכת אחרת להתחבר לנתוני העסק. כל מפתח שייך למשתמש שיצר אותו ופועל רק בתוך ההרשאות שלו, מצומצם לסוגי הרשומות
            ולהרשאה שבוחרים במפתח.
          </p>
          <p className="text-ink">
            מפתח פעיל עובד כבר עכשיו: מי שמחזיק בו יכול לקרוא ולשנות את הרשומות שבהרשאה שלו. מסרו אותו רק למי שסומכים עליו, ובטלו
            אותו כשהוא כבר לא בשימוש. איך מתחברים, אילו פעולות יש ומה המגבלות:{" "}
            <Link href={paths.developers} className="text-accent-strong underline underline-offset-4">
              תיעוד למפתחים
            </Link>
            .
          </p>
          {!inPlan ? <p className="text-ink">מפתחות API כלולים מחבילת Pro. בלי החבילה אפשר רק לבטל מפתחות קיימים.</p> : null}
          {!admin ? <p>מפתחות יוצרים בעלי העסק ומנהלי מערכת. כאן מופיעים המפתחות ששייכים לכם.</p> : null}
          {admin ? <p>{`פעילים: ${live} מתוך ${API_KEYS_LIVE_MAX}.`}</p> : null}
        </CardBody>
      </Card>

      {canCreate ? (
        <Card aria-labelledby="new-api-key-title">
          <CardHeader id="new-api-key-title" title="מפתח חדש" />
          <CardBody>
            <NewApiKeyForm orgId={orgId} />
          </CardBody>
        </Card>
      ) : null}

      <Card>
        {keys.length === 0 ? (
          <EmptyState title="עוד אין מפתחות" icon={<LockIcon />} compact />
        ) : (
          <ul className="divide-y divide-line">
            {keys.map((key) => (
              <li key={key.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <span className="break-words">{key.name}</span>
                    {stateBadge(key)}
                  </p>
                  <p className="text-sm text-ink-soft">
                    <span dir="ltr" className="font-mono">
                      {key.prefix}…
                    </span>
                    {` · ${names.get(key.userId) ?? "משתמש"} · ${scopeText(key)}`}
                  </p>
                  <p className="text-sm text-ink-soft">
                    {key.expiresAt ? `בתוקף עד ${formatDate(key.expiresAt)}` : "בלי תאריך תפוגה"}
                    {" · "}
                    {key.lastUsedAt ? `שימוש אחרון: ${formatDateTime(key.lastUsedAt)}` : "לא נעשה שימוש"}
                  </p>
                  <ApiKeyId id={key.id} />
                </div>
                {!key.revokedAt && (admin || key.userId === context.user.id) ? <RevokeApiKeyButton orgId={orgId} keyId={key.id} name={key.name} /> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
