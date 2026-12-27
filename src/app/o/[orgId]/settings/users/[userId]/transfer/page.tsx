import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { TransferRecordsForm } from "@/features/settings/components/transfer-records-form";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { formatNumber } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "העברת רשומות" };

type Props = { params: Promise<{ orgId: string; userId: string }> };

const KINDS = [
  { table: "leads", label: "לידים" },
  { table: "contacts", label: "אנשי קשר" },
  { table: "companies", label: "חברות" },
  { table: "deals", label: "עסקאות" },
  { table: "tasks", label: "משימות" },
  // transfer_records moves the meetings the person organizes (owner_id) too
  { table: "meetings", label: "פגישות" },
  // and the quotes and orders the person owns, in every status (shown only when there are any)
  { table: "quotes", label: "הצעות מחיר", optional: true },
  { table: "orders", label: "הזמנות", optional: true },
  // TKT-01 review: and the tickets the person owns
  { table: "tickets", label: "פניות שירות", optional: true },
  // RVW-240: and the projects the person owns
  { table: "projects", label: "פרויקטים", optional: true },
] as const;

export default async function TransferRecordsPage({ params }: Props) {
  const { orgId, userId } = await params;
  if (!isUuid(userId)) notFound();
  const { role, canWrite } = await getOrgContext(orgId);
  const back = { href: paths.settingsUsers(orgId), label: "משתמשים" };
  if (!isAdminRole(role) || !canWrite) {
    return (
      <>
        <PageHeader title="העברת רשומות" back={back} />
        <p>העברת רשומות מותרת לבעלים ולמנהלי מערכת.</p>
      </>
    );
  }
  const members = await listMembers(orgId);
  const person = members.find((m) => m.userId === userId);
  if (!person) notFound();

  const supabase = await createClient();
  const counts: Array<{ table: string; label: string; optional?: boolean; count: number }> = await Promise.all(
    KINDS.map(async (k) => {
      const result = await supabase.from(k.table).select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("owner_id", userId);
      must(result, `transfer count ${k.table}`);
      return { ...k, count: result.count ?? 0 };
    }),
  );
  // RVW-204: and the inbox conversations assigned to the person (assigned_to, read with the user's session); the handover
  // moves those the new person may take, so someone who holds only conversations can still be handed over
  const conversationsRead = await supabase
    .from("conversation_states")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .eq("assigned_to", userId);
  must(conversationsRead, "transfer count conversation_states");
  counts.push({ table: "conversation_states", label: "שיחות בתיבה", optional: true, count: conversationsRead.count ?? 0 });
  const total = counts.reduce((sum, c) => sum + c.count, 0);
  const candidates = members
    .filter((m) => m.userId !== userId && m.status === "active" && m.role !== "viewer")
    .map((m) => ({ userId: m.userId, name: m.name }));

  return (
    <>
      <PageHeader
        title={`העברת הרשומות של ${person.name}`}
        description={`כל מה שבבעלות ${person.name} עובר למשתמש אחר: לידים, אנשי קשר, חברות ועסקאות (גם בסל המחזור), משימות, פגישות, הצעות מחיר והזמנות, פניות שירות ופרויקטים, ושיחות בתיבה שהוקצו ל${person.name}.`}
        back={back}
      />
      <Card className="max-w-xl">
        <CardHeader title={total === 0 ? "אין רשומות להעביר" : `${formatNumber(total)} רשומות`} />
        <CardBody className="space-y-4">
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-md sm:grid-cols-3">
            {counts.filter((c) => !c.optional || c.count > 0).map((c) => (
              <li key={c.table}>
                {c.label}: <span className="font-semibold">{formatNumber(c.count)}</span>
              </li>
            ))}
          </ul>
          <TransferRecordsForm orgId={orgId} fromUserId={userId} fromName={person.name} total={total} candidates={candidates} />
          <p className="text-sm text-ink-soft">המשתמש החדש יקבל התראה אחת עם הסיכום. ההעברה לא מפעילה אוטומציות.</p>
        </CardBody>
      </Card>
    </>
  );
}
