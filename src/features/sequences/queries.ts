import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isSequenceStatus, readSteps, type SequenceObject, type SequenceStatus, type SequenceStep } from "./model";

export type Sequence = {
  id: string;
  name: string;
  objectType: SequenceObject;
  steps: SequenceStep[];
  stopOnReply: boolean;
  stopOnStatus: boolean;
  status: SequenceStatus;
  activatedAt: string | null;
  createdAt: string;
};

const COLUMNS = "id, name, object_type, steps, stop_on_reply, stop_on_status, status, activated_at, created_at";

type Row = {
  id: string;
  name: string;
  object_type: string;
  steps: unknown;
  stop_on_reply: boolean;
  stop_on_status: boolean;
  status: string;
  activated_at: string | null;
  created_at: string;
};

function toSequence(row: Row): Sequence {
  return {
    id: row.id,
    name: row.name,
    objectType: row.object_type === "contact" ? "contact" : "lead",
    steps: readSteps(row.steps),
    stopOnReply: row.stop_on_reply,
    stopOnStatus: row.stop_on_status,
    status: isSequenceStatus(row.status) ? row.status : "draft",
    activatedAt: row.activated_at,
    createdAt: row.created_at,
  };
}

/** The business's sequences, newest first (owners, admins and managers read them; RLS decides). */
export async function listSequences(orgId: string): Promise<Sequence[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("sequences").select(COLUMNS).eq("organization_id", orgId).order("created_at", { ascending: false }).order("id").limit(200),
    "sequences",
  );
  return rows.map((r) => toSequence(r as Row));
}

export async function getSequence(orgId: string, sequenceId: string): Promise<Sequence | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("sequences").select(COLUMNS).eq("organization_id", orgId).eq("id", sequenceId).maybeSingle(), "sequence");
  return row ? toSequence(row as Row) : null;
}

export type Enrollment = {
  id: string;
  recordId: string;
  recordName: string;
  status: string;
  stopReason: string | null;
  stepIndex: number;
  nextRunAt: string;
  enrolledAt: string;
};

export type EnrollmentCounts = { active: number; completed: number; stopped: number };

function countOf(res: { count: number | null; error: { code?: string } | null }): number {
  if (res.error) throw new Error(`sequence enrollment counts failed: ${res.error.code ?? "unknown"}`);
  return res.count ?? 0;
}

/** The newest 100 enrollments the person reads (RLS: owners and admins all, a manager the records he reads) and the counts. */
export async function listEnrollments(orgId: string, sequence: Sequence): Promise<{ rows: Enrollment[]; counts: EnrollmentCounts }> {
  const supabase = await createClient();
  const [rows, active, completed, stopped] = await Promise.all([
    supabase
      .from("sequence_enrollments")
      .select("id, lead_id, contact_id, status, stop_reason, step_index, next_run_at, enrolled_at")
      .eq("organization_id", orgId)
      .eq("sequence_id", sequence.id)
      .order("enrolled_at", { ascending: false })
      .order("id")
      .limit(100),
    supabase.from("sequence_enrollments").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("sequence_id", sequence.id).eq("status", "active"),
    supabase.from("sequence_enrollments").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("sequence_id", sequence.id).eq("status", "completed"),
    supabase.from("sequence_enrollments").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("sequence_id", sequence.id).eq("status", "stopped"),
  ]);
  const list = must(rows, "sequence enrollments");
  const ids = list.map((r) => (sequence.objectType === "lead" ? r.lead_id : r.contact_id)).filter((id): id is string => id !== null);
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const table = sequence.objectType === "lead" ? "leads" : "contacts";
    const found = must(await supabase.from(table).select("id, full_name").eq("organization_id", orgId).in("id", ids), "sequence enrollment names");
    for (const r of found) names.set(r.id, r.full_name ?? "");
  }
  return {
    rows: list.map((r) => {
      const recordId = (sequence.objectType === "lead" ? r.lead_id : r.contact_id) ?? "";
      return {
        id: r.id,
        recordId,
        recordName: names.get(recordId) || "רשומה",
        status: r.status,
        stopReason: r.stop_reason,
        stepIndex: r.step_index,
        nextRunAt: r.next_run_at,
        enrolledAt: r.enrolled_at,
      };
    }),
    counts: { active: countOf(active), completed: countOf(completed), stopped: countOf(stopped) },
  };
}
