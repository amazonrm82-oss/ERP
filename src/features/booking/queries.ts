import "server-only";

import { managedTeams } from "@/features/goals/grid";
import { getUserNames } from "@/features/shell/queries";
import type { BookingQuestion } from "@/lib/database.types";
import { must } from "@/lib/db-read";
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
  questions: BookingQuestion[];
  isActive: boolean;
};

/** The pages the user may see (RLS: their own; owners and admins all; a team manager their people's), newest first. */
export async function listBookingPages(orgId: string): Promise<BookingPageItem[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("booking_pages")
      .select("id, token, user_id, team_id, title, intro, meeting_type_id, source_id, min_notice_minutes, max_days_ahead, slot_step_minutes, cancel_notice_hours, questions, is_active, created_at, created_by, branch_id")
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
    teamIds.length > 0 ? bookingTeams(orgId, teamIds) : Promise.resolve({ teams: new Map<string, BookingTeam>(), roles: new Map<string, string>() }),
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
      teamRepIds: row.team_id ? teamPageReps(teams.teams.get(row.team_id)?.members ?? [], row.created_by, teams.roles) : [],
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
      branchId: row.branch_id,
      questions: readQuestions(row.questions),
      isActive: row.is_active,
    };
  });
}

type BookingTeam = { name: string; members: string[] };

/**
 * CAL-15: the teams of team pages with the members of each team and of every team below it (owner (608) ב, the walk of
 * app.booking_team_reps, 10 levels), and the roles of the business's active members.
 */
async function bookingTeams(orgId: string, teamIds: string[]): Promise<{ teams: Map<string, BookingTeam>; roles: Map<string, string> }> {
  const supabase = await createClient();
  const [teams, members, memberships] = await Promise.all([
    supabase.from("teams").select("id, name, parent_team_id").eq("organization_id", orgId).then((r) => must(r, "booking teams")),
    supabase.from("team_members").select("team_id, user_id").eq("organization_id", orgId).then((r) => must(r, "booking team members")),
    supabase.from("memberships").select("user_id, role, status").eq("organization_id", orgId).then((r) => must(r, "booking memberships")),
  ]);
  const roles = new Map(memberships.filter((m) => m.status === "active").map((m) => [m.user_id, m.role as string]));
  const below = (root: string): Set<string> => {
    const tree = new Set([root]);
    let level = [root];
    for (let depth = 1; depth < 10 && level.length > 0; depth++) {
      level = teams.filter((t) => t.parent_team_id !== null && level.includes(t.parent_team_id) && !tree.has(t.id)).map((t) => t.id);
      for (const id of level) tree.add(id);
    }
    return tree;
  };
  return {
    teams: new Map(
      teams
        .filter((t) => teamIds.includes(t.id))
        .map((t) => {
          const tree = below(t.id);
          return [t.id, { name: t.name, members: [...new Set(members.filter((m) => tree.has(m.team_id)).map((m) => m.user_id))] }];
        }),
    ),
    roles,
  };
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
