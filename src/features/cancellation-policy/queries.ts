import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { DEFAULT_POLICY, type CancellationPolicy, type PolicyAction, type PolicyEvent } from "./policy";

/** PKG-04: the business's policy, read under the user's own rights (members read); no row = the defaults (off). */
export async function getCancellationPolicy(orgId: string): Promise<CancellationPolicy> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("cancellation_policies")
      .select("enabled, late_hours, late_cancel_action, no_show_action, fee_agorot")
      .eq("organization_id", orgId)
      .limit(1),
    "cancellation policy",
  );
  const row = rows[0];
  if (!row) return DEFAULT_POLICY;
  return {
    enabled: row.enabled,
    lateHours: row.late_hours,
    lateCancelAction: row.late_cancel_action as PolicyAction,
    noShowAction: row.no_show_action as PolicyAction,
    feeAgorot: row.fee_agorot,
  };
}

/**
 * PKG-04: what the policy did to the given meetings (RLS: whoever reads the meeting), events that have not ended (a waived one
 * stays, with its reason), newest first, by meeting.
 */
export async function listMeetingPolicyEvents(orgId: string, meetingIds: string[]): Promise<Map<string, PolicyEvent[]>> {
  const byMeeting = new Map<string, PolicyEvent[]>();
  if (meetingIds.length === 0) return byMeeting;
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("meeting_policy_events")
      .select("id, meeting_id, kind, action, fee_agorot, deposit_kept, deposit_refund_agorot, note, waived_at, waive_reason, ended_at")
      .eq("organization_id", orgId)
      .in("meeting_id", meetingIds.slice(0, 200))
      .is("ended_at", null)
      .is("enrollment_id", null)
      .order("created_at", { ascending: false })
      .limit(400),
    "meeting policy events",
  );
  for (const r of rows) {
    const list = byMeeting.get(r.meeting_id) ?? [];
    list.push(toEvent(r));
    byMeeting.set(r.meeting_id, list);
  }
  return byMeeting;
}

type EventRow = {
  id: string;
  kind: string;
  action: string;
  fee_agorot: number | null;
  deposit_kept: boolean;
  deposit_refund_agorot: number | null;
  note: string | null;
  waived_at: string | null;
  waive_reason: string | null;
  ended_at: string | null;
};

function toEvent(r: EventRow): PolicyEvent {
  return {
    id: r.id,
    kind: r.kind as PolicyEvent["kind"],
    action: r.action as PolicyEvent["action"],
    feeAgorot: r.fee_agorot,
    depositKept: r.deposit_kept,
    depositRefundAgorot: r.deposit_refund_agorot,
    note: r.note as PolicyEvent["note"],
    waivedAt: r.waived_at,
    waiveReason: r.waive_reason,
    endedAt: r.ended_at,
  };
}
