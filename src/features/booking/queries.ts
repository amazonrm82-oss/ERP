import "server-only";

import { managedTeams } from "@/features/goals/grid";
import { getUserNames } from "@/features/shell/queries";
import type { BookingQuestion } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { readAllPages } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import { readQuestions, teamPageReps } from "./schema";

/** A booking page as the settings page shows it (CAL-10). */
export type BookingPageItem = {
  id: string;
  token: string;
  // the rep's page; null on a team page (CAL-15)
  userId: string | null;
  repName: string;
  // CAL-15: a team page: the team, its name, and its reps (the rule of app.booking_page_reps, see teamPageReps)
  teamId: string | null;
  teamName: string | null;
  teamRepIds: string[];
  title: string;
  intro: string | null;
  meetingTypeId: string | null;
  meetingTypeName: string | null;
  // the type is gone or hidden: the public page answers "not found"
  meetingTypeUsable: boolean;
  sourceId: string | null;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  slotStepMinutes: number;
  // CAL-10b: up to how many hours before the start the customer may cancel or change online
  cancelNoticeHours: number;
  // BRN-02: meetings booked through the page get this branch
  branchId: string | null;
  // CAL-16: the waitlist and the deposit (agorot)
  waitlistEnabled: boolean;
  depositAgorot: number | null;
  /** CAL-16 (owner (960) ב): hours after the booking until an unpaid deposit cancels it */
  depositCancelHours: number;
  questions: BookingQuestion[];
  isActive: boolean;
};

/** The pages the user may see (RLS: their own; owners and admins all; a team manager their people's), newest first. */
export async function listBookingPages(orgId: string): Promise<BookingPageItem[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("booking_pages")
      .select("id, token, user_id, team_id, title, intro, meeting_type_id, source_id, min_notice_minutes, max_days_ahead, slot_step_minutes, cancel_notice_hours, questions, is_active, created_at, branch_id, waitlist_enabled, deposit_agorot, deposit_cancel_hours")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true }),
    "booking pages",
  );
  const typeIds = [...new Set(rows.map((r) => r.meeting_type_id).filter((id): id is string => id !== null))];
  const teamIds = [...new Set(rows.map((r) => r.team_id).filter((id): id is string => id !== null))];
  const [types, names, teams] = await Promise.all([
    typeIds.length > 0
      ? supabase.from("meeting_types").select("id, name, is_active").eq("organization_id", orgId).in("id", typeIds).then((r) => must(r, "booking page types"))
      : Promise.resolve([]),
    getUserNames(rows.map((r) => r.user_id).filter((id): id is string => id !== null)),
    teamIds.length > 0 ? bookingTeams(orgId, teamIds) : Promise.resolve(NO_TEAMS),
  ]);
  const typeById = new Map(types.map((t) => [t.id, t]));
  return rows.map((row) => {
    const type = row.meeting_type_id ? typeById.get(row.meeting_type_id) : undefined;
    return {
      id: row.id,
      token: row.token,
      userId: row.user_id,
      repName: row.user_id ? (names.get(row.user_id) ?? "משתמש") : "",
      teamId: row.team_id,
      teamName: row.team_id ? (teams.teams.get(row.team_id)?.name ?? "צוות") : null,
      teamRepIds: row.team_id ? teamPageReps(teams.teams.get(row.team_id)?.members ?? [], teams.roles, teams.optedOut) : [],
      title: row.title,
      intro: row.intro,
      meetingTypeId: row.meeting_type_id,
      meetingTypeName: type?.name ?? null,
      meetingTypeUsable: Boolean(type?.is_active),
      sourceId: row.source_id,
      minNoticeMinutes: row.min_notice_minutes,
      maxDaysAhead: row.max_days_ahead,
      slotStepMinutes: row.slot_step_minutes,
      cancelNoticeHours: row.cancel_notice_hours,
      waitlistEnabled: row.waitlist_enabled,
      depositAgorot: row.deposit_agorot,
      depositCancelHours: row.deposit_cancel_hours ?? 24,
      branchId: row.branch_id,
      questions: readQuestions(row.questions),
      isActive: row.is_active,
    };
  });
}

type BookingTeam = { name: string; members: string[] };
type BookingTeams = { teams: Map<string, BookingTeam>; roles: Map<string, string>; optedOut: Set<string> };
const NO_TEAMS: BookingTeams = { teams: new Map(), roles: new Map(), optedOut: new Set() };

/**
 * CAL-15: the teams of team pages with the members of each team and of every team below it (the walk of
 * app.booking_team_reps, 10 levels), the roles of the business's active members, and the managers who took themselves
 * out of team pages (as RLS shows them: all to owners and admins, one's own row to anyone else). Each table is read in
 * full, page by page (RVW-2).
 */
async function bookingTeams(orgId: string, teamIds: string[]): Promise<BookingTeams> {
  const supabase = await createClient();
  const [teams, members, memberships, optouts] = await Promise.all([
    readAllPages(async (from, to) =>
      must(await supabase.from("teams").select("id, name, parent_team_id").eq("organization_id", orgId).order("id").range(from, to), "booking teams"),
    ),
    readAllPages(async (from, to) =>
      must(
        await supabase.from("team_members").select("team_id, user_id").eq("organization_id", orgId).order("team_id").order("user_id").range(from, to),
        "booking team members",
      ),
    ),
    readAllPages(async (from, to) =>
      must(await supabase.from("memberships").select("user_id, role, status").eq("organization_id", orgId).order("user_id").range(from, to), "booking memberships"),
    ),
    readAllPages(async (from, to) =>
      must(await supabase.from("booking_team_optouts").select("user_id").eq("organization_id", orgId).order("user_id").range(from, to), "booking team opt-outs"),
    ),
  ]);
  const teamRows = teams.rows;
  const memberRows = members.rows;
  const roles = new Map(memberships.rows.filter((m) => m.status === "active").map((m) => [m.user_id, m.role as string]));
  const below = (root: string): Set<string> => {
    const tree = new Set([root]);
    let level = [root];
    for (let depth = 1; depth < 10 && level.length > 0; depth++) {
      level = teamRows.filter((t) => t.parent_team_id !== null && level.includes(t.parent_team_id) && !tree.has(t.id)).map((t) => t.id);
      for (const id of level) tree.add(id);
    }
    return tree;
  };
  return {
    teams: new Map(
      teamRows
        .filter((t) => teamIds.includes(t.id))
        .map((t) => {
          const tree = below(t.id);
          return [t.id, { name: t.name, members: [...new Set(memberRows.filter((m) => tree.has(m.team_id)).map((m) => m.user_id))] }];
        }),
    ),
    roles,
    optedOut: new Set(optouts.rows.map((o) => o.user_id)),
  };
}

/** CAL-15 (owner (614) ב): whether this person took themselves out of team booking pages in this business. */
export async function myTeamBookingOptOut(orgId: string, userId: string): Promise<boolean> {
  const supabase = await createClient();
  const rows = must(await supabase.from("booking_team_optouts").select("id").eq("organization_id", orgId).eq("user_id", userId), "booking team opt-out");
  return rows.length > 0;
}

/**
 * CAL-15: the teams a person may make a team page for: every team for owners and admins, the teams a manager (role
 * manager) manages or that sit below one (the rule of app.booking_manages_team_page; the database decides either way).
 */
export async function bookingPageTeams(orgId: string, userId: string, admin: boolean): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const [teams, members] = await Promise.all([
    supabase.from("teams").select("id, name, parent_team_id").eq("organization_id", orgId).order("name"),
    admin ? Promise.resolve({ data: [], error: null }) : supabase.from("team_members").select("team_id, user_id, is_manager").eq("organization_id", orgId),
  ]);
  const teamRows = must(teams, "teams");
  const managed = admin ? null : managedTeams(userId, teamRows, must(members, "team members"));
  return teamRows.filter((t) => managed === null || managed.has(t.id)).map((t) => ({ id: t.id, name: t.name }));
}

/** Whether the rep (or, without one, the business) has working hours: without them the page offers no times. */
export async function repHasHours(orgId: string, userIds: string[]): Promise<{ business: boolean; people: Set<string> }> {
  const supabase = await createClient();
  const [settings, profiles] = await Promise.all([
    supabase.from("org_calendar_settings").select("working_hours").eq("organization_id", orgId).maybeSingle(),
    userIds.length > 0 ? supabase.from("profiles").select("id, working_hours").in("id", userIds) : Promise.resolve({ data: [], error: null }),
  ]);
  const business = must(settings, "calendar settings")?.working_hours != null;
  const people = new Set(must(profiles, "profiles hours").filter((p) => p.working_hours != null).map((p) => p.id));
  return { business, people };
}

/**
 * The people a team manager may make and manage pages for: `member`-role people of the teams they manage or a team
 * below (the rule of app.booking_manages_rep; the database decides either way).
 */
export async function managedBookingReps(orgId: string, userId: string): Promise<Set<string>> {
  const supabase = await createClient();
  const [teams, members] = await Promise.all([
    supabase.from("teams").select("id, parent_team_id").eq("organization_id", orgId),
    supabase.from("team_members").select("team_id, user_id, is_manager").eq("organization_id", orgId),
  ]);
  const memberRows = must(members, "team members");
  const managed = managedTeams(userId, must(teams, "teams"), memberRows);
  return new Set(memberRows.filter((m) => managed.has(m.team_id) && m.user_id !== userId).map((m) => m.user_id));
}

/** CAL-16: a waiting entry of a booking page, with the person's name and phone read under the user's own rights. */
export type WaitlistEntryItem = {
  id: string;
  pageId: string;
  pageTitle: string;
  wantedOn: string;
  kind: "lead" | "contact";
  recordId: string;
  name: string | null;
  phone: string | null;
};

/** CAL-16: the waiting entries of the pages the user reads (RLS), from today in the business zone, oldest day first. */
export async function listWaitlistEntries(orgId: string, today: string, pageTitles: Map<string, string>): Promise<WaitlistEntryItem[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("booking_waitlist_entries")
      .select("id, page_id, wanted_on, lead_id, contact_id")
      .eq("organization_id", orgId)
      .eq("status", "waiting")
      .gte("wanted_on", today)
      .order("wanted_on", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(200),
    "booking waitlist",
  );
  const leadIds = rows.map((r) => r.lead_id).filter((id): id is string => id !== null);
  const contactIds = rows.map((r) => r.contact_id).filter((id): id is string => id !== null);
  const [leads, contacts] = await Promise.all([
    leadIds.length > 0
      ? supabase.from("leads").select("id, full_name, phone").eq("organization_id", orgId).in("id", leadIds).then((r) => must(r, "waitlist leads"))
      : Promise.resolve([]),
    contactIds.length > 0
      ? supabase.from("contacts").select("id, first_name, last_name, phone").eq("organization_id", orgId).in("id", contactIds).then((r) => must(r, "waitlist contacts"))
      : Promise.resolve([]),
  ]);
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const contactById = new Map(contacts.map((c) => [c.id, c]));
  return rows.map((r) => {
    const lead = r.lead_id ? leadById.get(r.lead_id) : undefined;
    const contact = r.contact_id ? contactById.get(r.contact_id) : undefined;
    return {
      id: r.id,
      pageId: r.page_id,
      pageTitle: pageTitles.get(r.page_id) ?? "",
      wantedOn: r.wanted_on,
      kind: r.lead_id ? "lead" : "contact",
      recordId: (r.lead_id ?? r.contact_id) as string,
      // a record the user does not read shows no name (the page's manager still sees the entry)
      name: lead ? lead.full_name : contact ? [contact.first_name, contact.last_name].filter(Boolean).join(" ") || null : null,
      phone: lead?.phone ?? contact?.phone ?? null,
    };
  });
}
