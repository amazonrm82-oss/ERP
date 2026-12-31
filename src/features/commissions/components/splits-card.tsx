import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { managedTeams } from "@/features/goals/grid";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { deleteCommissionSplitAction } from "../actions";
import { bpText } from "../model";
import { listDealSplits } from "../queries";
import { SplitForm } from "./small-forms";

type Props = {
  orgId: string;
  dealId: string;
  ownerId: string | null;
  // owners and admins (owner (931) ב; the database decides again)
  mayEdit: boolean;
  // review of (931): the deal team's manager (a manager by role who manages the deal's team or a team above it, the rule of
  // app.manages_team) reads every share but changes none, so sees the owner's remainder read only
  teamId: string | null;
  viewer: { userId: string; role: string | null };
};

async function managesDealTeam(orgId: string, userId: string, teamId: string): Promise<boolean> {
  const supabase = await createClient();
  const [teams, members] = await Promise.all([
    supabase.from("teams").select("id, parent_team_id").eq("organization_id", orgId),
    supabase.from("team_members").select("team_id, user_id, is_manager").eq("organization_id", orgId),
  ]);
  return managedTeams(userId, must(teams, "teams"), must(members, "team_members")).has(teamId);
}

/**
 * CMS-03: how the deal's commission is split. Whatever the shares leave goes to the deal's owner; without shares the owner
 * takes it all. Shown only while the business's plan holds `commissions`. A person sees their own share, the shares of people
 * whose commissions they may see, and every share of a deal they may split or, as the deal team's manager, edit (RLS); the owner's
 * remainder only then (to the manager read only).
 */
export async function CommissionSplitsCard({ orgId, dealId, ownerId, mayEdit, teamId, viewer }: Props) {
  if (!(await orgHasFeature(orgId, "commissions"))) return null;
  const readsAll = !mayEdit && viewer.role === "manager" && teamId !== null && (await managesDealTeam(orgId, viewer.userId, teamId));
  const [splits, members] = await Promise.all([listDealSplits(orgId, dealId), listMembers(orgId)]);
  if (splits.length === 0 && !mayEdit) return null;
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const total = splits.reduce((sum, split) => sum + split.shareBp, 0);
  const choices = members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ value: m.userId, label: m.name }));
  return (
    // issue #32 1.4: data-has-content tells the collapsed section around the card (the deal card) to show it open while a share is set
    <Card aria-labelledby={`splits-${dealId}`} data-has-content={splits.length > 0 ? "" : undefined}>
      <CardHeader id={`splits-${dealId}`} title="חלוקת עמלה" />
      <CardBody className="space-y-3 text-md">
        {splits.length === 0 ? (
          <p className="text-ink-soft">העמלה כולה של האחראי על העסקה.</p>
        ) : (
          <ul className="space-y-1">
            {splits.map((split) => (
              <li key={split.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {names.get(split.userId) ?? "משתמש שאינו פעיל"}: <span dir="ltr">{bpText(split.shareBp)}</span>
                </span>
                {mayEdit ? (
                  <ActionButton action={deleteCommissionSplitAction.bind(null, orgId, dealId, split.id)} pendingText="מוחקים…" variant="danger-ghost" srLabel={names.get(split.userId)}>
                    הסרה
                  </ActionButton>
                ) : null}
              </li>
            ))}
            {mayEdit || readsAll ? (
              <li className="text-ink-soft">
                {ownerId ? `${names.get(ownerId) ?? "האחראי"} (אחראי): ` : "בלי אחראי: "}
                <span dir="ltr">{bpText(10000 - total)}</span>
              </li>
            ) : null}
          </ul>
        )}
        {mayEdit ? <SplitForm orgId={orgId} dealId={dealId} members={choices} /> : null}
      </CardBody>
    </Card>
  );
}
