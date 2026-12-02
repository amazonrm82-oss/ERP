import "server-only";

import { listMembers, orgHasFeature } from "@/features/settings/queries";
import type { MembershipRole } from "@/lib/database.types";

import type { ShareKind } from "../model";
import { listRecordShares, maySharePerRole, withNames } from "../queries";
import { ShareDialog } from "./share-dialog";

type Props = {
  orgId: string;
  kind: ShareKind;
  recordId: string;
  role: MembershipRole | null;
  userId: string;
  canWrite: boolean;
};

/**
 * REC-12: the share control of a record page. Shown to whoever may share (owners, admins, managers by role) and to anyone
 * the record is shared with; hidden otherwise. Its reads wait in the page's Suspense.
 */
export async function ShareButton({ orgId, kind, recordId, role, userId, canWrite }: Props) {
  const [rows, members, inPlan] = await Promise.all([listRecordShares(orgId, kind, recordId), listMembers(orgId), orgHasFeature(orgId, "record_sharing")]);
  const canShare = canWrite && maySharePerRole(role);
  if (!canShare && rows.length === 0) return null;
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const choices = canShare
    ? members
        .filter((m) => m.status === "active" && m.userId !== userId && m.role !== "owner" && m.role !== "admin")
        .map((m) => ({ userId: m.userId, name: m.name, viewer: m.role === "viewer" }))
    : [];
  return (
    <ShareDialog
      orgId={orgId}
      kind={kind}
      recordId={recordId}
      shares={withNames(rows, names)}
      members={choices}
      canShare={canShare}
      inPlan={inPlan}
    />
  );
}
