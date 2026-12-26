import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { Attendance, EnrollmentStatus } from "./schema";

export type ClassItem = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  capacity: number;
  location: string | null;
  meetingTypeId: string | null;
  enrolled: number;
  waiting: number;
};

export type EnrollmentItem = {
  id: string;
  kind: "lead" | "contact";
  recordId: string;
  name: string | null;
  phone: string | null;
  status: EnrollmentStatus;
  attendance: Attendance | null;
  usedEntry: boolean;
  createdAt: string;
};

const CLASS_COLUMNS = "id, title, starts_at, ends_at, status, capacity, location, meeting_type_id";

type ClassRow = { id: string; title: string; starts_at: string; ends_at: string; status: string; capacity: number | null; location: string | null; meeting_type_id: string | null };

function toClass(row: ClassRow, counts: Map<string, { enrolled: number; waiting: number }>): ClassItem {
  const c = counts.get(row.id) ?? { enrolled: 0, waiting: 0 };
  return {
    id: row.id,
    title: row.title,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    capacity: row.capacity ?? 0,
    location: row.location,
    meetingTypeId: row.meeting_type_id,
    enrolled: c.enrolled,
    waiting: c.waiting,
  };
}

async function countsFor(orgId: string, ids: string[]): Promise<Map<string, { enrolled: number; waiting: number }>> {
  const counts = new Map<string, { enrolled: number; waiting: number }>();
  if (ids.length === 0) return counts;
  // the true counts (public.class_counts, definer, counts only for classes the user reads): the enrollments a user reads are
  // only those of people they read, so counting them could show room that is not there
  const supabase = await createClient();
  const rows = must(await supabase.rpc("class_counts", { p_org: orgId, p_meetings: ids.slice(0, 200) }), "class counts");
  for (const r of rows) counts.set(r.meeting_id, { enrolled: r.enrolled, waiting: r.waitlisted });
  return counts;
}

/** PKG-05: the classes the user reads (RLS) from a day ago on, soonest first (100). */
export async function listClasses(orgId: string): Promise<ClassItem[]> {
  const supabase = await createClient();
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const rows = must(
    await supabase
      .from("meetings")
      .select(CLASS_COLUMNS)
      .eq("organization_id", orgId)
      .not("capacity", "is", null)
      .gte("ends_at", since)
      .order("starts_at", { ascending: true })
      .limit(100),
    "classes",
  );
  const counts = await countsFor(orgId, rows.map((r) => r.id));
  return rows.map((r) => toClass(r, counts));
}

/** PKG-05: one class the user reads, else null. */
export async function getClass(orgId: string, meetingId: string): Promise<ClassItem | null> {
  const supabase = await createClient();
  const rows = must(await supabase.from("meetings").select(CLASS_COLUMNS).eq("organization_id", orgId).eq("id", meetingId).limit(1), "class");
  const row = rows[0];
  if (!row || row.capacity === null) return null;
  return toClass(row, await countsFor(orgId, [row.id]));
}

/** PKG-05: a class's roster (enrolled and waiting first, then cancelled), names read under the user's own rights. */
export async function listEnrollments(orgId: string, meetingId: string): Promise<EnrollmentItem[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("class_enrollments")
      .select("id, lead_id, contact_id, status, attendance, punch_card_use_id, created_at")
      .eq("organization_id", orgId)
      .eq("meeting_id", meetingId)
      .order("created_at", { ascending: true })
      .limit(1000),
    "class roster",
  );
  const leadIds = rows.map((r) => r.lead_id).filter((id): id is string => id !== null);
  const contactIds = rows.map((r) => r.contact_id).filter((id): id is string => id !== null);
  const [leads, contacts] = await Promise.all([
    leadIds.length > 0
      ? supabase.from("leads").select("id, full_name, phone").eq("organization_id", orgId).in("id", leadIds).then((r) => must(r, "roster leads"))
      : Promise.resolve([]),
    contactIds.length > 0
      ? supabase.from("contacts").select("id, full_name, phone").eq("organization_id", orgId).in("id", contactIds).then((r) => must(r, "roster contacts"))
      : Promise.resolve([]),
  ]);
  const names = new Map<string, { name: string | null; phone: string | null }>([
    ...leads.map((l) => [l.id, { name: l.full_name, phone: l.phone }] as const),
    ...contacts.map((c) => [c.id, { name: c.full_name, phone: c.phone }] as const),
  ]);
  const order: Record<string, number> = { enrolled: 0, waitlisted: 1, cancelled: 2 };
  return rows
    .map((r) => {
      const recordId = (r.lead_id ?? r.contact_id) as string;
      const who = names.get(recordId);
      return {
        id: r.id,
        kind: (r.lead_id ? "lead" : "contact") as "lead" | "contact",
        recordId,
        name: who?.name ?? null,
        phone: who?.phone ?? null,
        status: r.status as EnrollmentStatus,
        attendance: r.attendance as Attendance | null,
        usedEntry: r.punch_card_use_id !== null,
        createdAt: r.created_at,
      };
    })
    .sort((a, b) => order[a.status] - order[b.status] || a.createdAt.localeCompare(b.createdAt));
}
