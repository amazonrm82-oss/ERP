import "server-only";

import { cache } from "react";

import { orgHasFeature } from "@/features/settings/queries";
import { must } from "@/lib/db-read";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

import { projectBudgetFrom, type ProjectBudget } from "./budget";
import { readTemplateTasks, type Project, type ProjectStage, type ProjectTemplate } from "./model";

/**
 * PRJ-01 (owner (902) ב): projects show while the plan holds `projects` AND the business switched the module on (off by
 * default, as orders). Hours (PRJ-04) have their own key `time_tracking`. Off only hides; the database refuses writes.
 */
export const getProjectsAccess = cache(async (orgId: string): Promise<{ inPlan: boolean; on: boolean; timeInPlan: boolean }> => {
  const supabase = await createClient();
  const [inPlan, timeInPlan, modules] = await Promise.all([
    orgHasFeature(orgId, "projects"),
    orgHasFeature(orgId, "time_tracking"),
    supabase.from("org_modules").select("projects_enabled").eq("organization_id", orgId).maybeSingle(),
  ]);
  const enabled = !modules.error && modules.data?.projects_enabled === true;
  return { inPlan, on: inPlan && enabled, timeInPlan };
});

const PROJECT_COLUMNS =
  "id, name, description, deal_id, contact_id, company_id, stage_id, template_id, owner_id, team_id, start_date, due_date, completed_at, created_at";

type ProjectDbRow = {
  id: string;
  name: string;
  description: string | null;
  deal_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  stage_id: string;
  template_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  start_date: string;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
};

function toProject(row: ProjectDbRow): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    dealId: row.deal_id,
    contactId: row.contact_id,
    companyId: row.company_id,
    stageId: row.stage_id,
    templateId: row.template_id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    startDate: row.start_date,
    dueDate: row.due_date,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

export const listProjectStages = cache(async (orgId: string): Promise<ProjectStage[]> => {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("project_stages").select("id, name, position, kind, color, template_id").eq("organization_id", orgId).order("position").order("name"),
    "project stages",
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    position: row.position,
    kind: row.kind === "done" ? "done" : "open",
    color: row.color,
    templateId: row.template_id,
  }));
});

export const listProjectTemplates = cache(async (orgId: string): Promise<ProjectTemplate[]> => {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("project_templates")
      .select("id, name, description, stage_id, due_days, tasks, auto_on_won, auto_pipeline_id, is_active")
      .eq("organization_id", orgId)
      .order("name"),
    "project templates",
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    stageId: row.stage_id,
    dueDays: row.due_days,
    tasks: readTemplateTasks(row.tasks),
    autoOnWon: row.auto_on_won,
    autoPipelineId: row.auto_pipeline_id,
    isActive: row.is_active,
  }));
});

/** The projects the person reads (RLS), newest first; at most 500 (the board and list show them all). */
export async function listProjects(orgId: string, options: { dealId?: string } = {}): Promise<Project[]> {
  const supabase = await createClient();
  let query = supabase.from("projects").select(PROJECT_COLUMNS).eq("organization_id", orgId);
  if (options.dealId) query = query.eq("deal_id", options.dealId);
  const rows = must(await query.order("created_at", { ascending: false }).order("name").order("id").limit(500), "projects");
  return (rows as ProjectDbRow[]).map(toProject);
}

export async function getProject(orgId: string, projectId: string): Promise<Project | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("projects").select(PROJECT_COLUMNS).eq("organization_id", orgId).eq("id", projectId).maybeSingle(), "project");
  return row ? toProject(row as ProjectDbRow) : null;
}

/** Task counts of each project (all its live tasks, whatever the person sees; counts only). */
export async function projectProgress(orgId: string, ids: string[]): Promise<Map<string, { total: number; done: number }>> {
  const result = new Map<string, { total: number; done: number }>();
  if (ids.length === 0) return result;
  const supabase = await createClient();
  for (let start = 0; start < ids.length; start += 500) {
    const rows = must(await supabase.rpc("project_progress", { p_org: orgId, p_ids: ids.slice(start, start + 500) }), "project progress");
    for (const row of rows ?? []) result.set(row.project_id, { total: row.total, done: row.done });
  }
  return result;
}

// review L4: a done task's event keeps the task id only; its title is read now, under the reader's own rights (RLS)
export type ProjectEvent = { id: string; kind: string; actorId: string | null; detail: Record<string, unknown>; createdAt: string; taskTitle: string | null };

export async function listProjectEvents(orgId: string, projectId: string): Promise<ProjectEvent[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("project_events")
      .select("id, kind, actor_id, detail, created_at")
      .eq("organization_id", orgId)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(200),
    "project events",
  );
  const events = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    actorId: row.actor_id,
    detail: row.detail && typeof row.detail === "object" && !Array.isArray(row.detail) ? (row.detail as Record<string, unknown>) : {},
    createdAt: row.created_at,
  }));
  const taskIds = [
    ...new Set(
      events
        .filter((event) => event.kind === "task_done")
        .map((event) => event.detail.task_id)
        .filter((id): id is string => typeof id === "string" && isUuid(id)),
    ),
  ];
  const titles = new Map<string, string>();
  if (taskIds.length > 0) {
    const tasks = must(await supabase.from("tasks").select("id, title").eq("organization_id", orgId).in("id", taskIds), "project event tasks");
    for (const task of tasks) titles.set(task.id, task.title);
  }
  return events.map((event) => ({
    ...event,
    taskTitle: event.kind === "task_done" && typeof event.detail.task_id === "string" ? (titles.get(event.detail.task_id) ?? null) : null,
  }));
}

export type ProjectTask = { id: string; title: string; status: string; dueAt: string | null; ownerId: string | null; taskType: string };

/** The project's tasks the person reads (RLS). */
export async function listProjectTasks(orgId: string, projectId: string): Promise<ProjectTask[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("tasks")
      .select("id, title, status, due_at, owner_id, task_type")
      .eq("organization_id", orgId)
      .eq("project_id", projectId)
      .is("deleted_at", null)
      .order("due_at", { ascending: true, nullsFirst: false })
      .order("id")
      .limit(500),
    "project tasks",
  );
  return rows.map((row) => ({ id: row.id, title: row.title, status: row.status, dueAt: row.due_at, ownerId: row.owner_id, taskType: row.task_type }));
}

/** The names of linked records the person reads (an unreadable one is left out). */
export async function linkedNames(orgId: string, project: Pick<Project, "dealId" | "contactId" | "companyId">) {
  const supabase = await createClient();
  const [deal, contact, company] = await Promise.all([
    project.dealId ? supabase.from("deals").select("name").eq("organization_id", orgId).eq("id", project.dealId).maybeSingle() : null,
    project.contactId
      ? supabase.from("contacts").select("first_name, last_name").eq("organization_id", orgId).eq("id", project.contactId).maybeSingle()
      : null,
    project.companyId ? supabase.from("companies").select("name").eq("organization_id", orgId).eq("id", project.companyId).maybeSingle() : null,
  ]);
  // review L7: a failed read is an error page, not a missing name
  if (deal?.error) must(deal, "project deal");
  if (contact?.error) must(contact, "project contact");
  if (company?.error) must(company, "project company");
  const contactRow = contact?.data;
  return {
    deal: deal?.data?.name ?? null,
    contact: contactRow ? [contactRow.first_name, contactRow.last_name].filter(Boolean).join(" ") : null,
    company: company?.data?.name ?? null,
  };
}

export type TimeEntry = {
  id: string;
  userId: string | null;
  projectId: string | null;
  taskId: string | null;
  entryDate: string;
  minutes: number | null;
  runningSince: string | null;
  description: string | null;
  billable: boolean;
  // PRJ-05: the draft or numbered order line that billed it (server only)
  billedOrderLineId: string | null;
};

const TIME_COLUMNS = "id, user_id, project_id, task_id, entry_date, minutes, running_since, description, billable, billed_order_line_id";

type TimeDbRow = {
  id: string;
  user_id: string | null;
  project_id: string | null;
  task_id: string | null;
  entry_date: string;
  minutes: number | null;
  running_since: string | null;
  description: string | null;
  billable: boolean;
  billed_order_line_id: string | null;
};

function toEntry(row: TimeDbRow): TimeEntry {
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    taskId: row.task_id,
    entryDate: row.entry_date,
    minutes: row.minutes,
    runningSince: row.running_since,
    description: row.description,
    billable: row.billable,
    billedOrderLineId: row.billed_order_line_id,
  };
}

/** Hours the person sees (RLS: their own; a team manager their people's; owners and admins all), newest first. */
export async function listTimeEntries(orgId: string, filter: { projectId?: string; userId?: string; from?: string }): Promise<TimeEntry[]> {
  const supabase = await createClient();
  let query = supabase.from("time_entries").select(TIME_COLUMNS).eq("organization_id", orgId);
  if (filter.projectId) query = query.eq("project_id", filter.projectId);
  if (filter.userId) query = query.eq("user_id", filter.userId);
  if (filter.from) query = query.gte("entry_date", filter.from);
  const rows = must(await query.order("entry_date", { ascending: false }).order("created_at", { ascending: false }).order("id").limit(500), "time entries");
  return (rows as TimeDbRow[]).map(toEntry);
}

/** The person's own running stopwatch, if any. */
export async function runningEntry(orgId: string, userId: string): Promise<TimeEntry | null> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("time_entries").select(TIME_COLUMNS).eq("organization_id", orgId).eq("user_id", userId).not("running_since", "is", null).maybeSingle(),
    "running time entry",
  );
  return row ? toEntry(row as TimeDbRow) : null;
}

/** The project names the person reads, for pickers (open projects first). */
export async function projectOptions(orgId: string): Promise<Array<{ id: string; name: string }>> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("projects").select("id, name, completed_at").eq("organization_id", orgId).order("completed_at", { ascending: false, nullsFirst: true }).order("name").limit(500),
    "project options",
  );
  return rows.map((row) => ({ id: row.id, name: row.name }));
}

/** Won deals the person reads, newest close first (200), plus the one a deal page asked for. */
export async function wonDealOptions(orgId: string, includeId?: string): Promise<Array<{ id: string; name: string }>> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("deals")
      .select("id, name")
      .eq("organization_id", orgId)
      .eq("status", "won")
      .is("deleted_at", null)
      .order("closed_at", { ascending: false, nullsFirst: false })
      .order("id")
      .limit(200),
    "won deals",
  );
  const list = rows.map((row) => ({ id: row.id, name: row.name }));
  if (includeId && !list.some((deal) => deal.id === includeId)) {
    const extra = await supabase.from("deals").select("id, name").eq("organization_id", orgId).eq("id", includeId).eq("status", "won").is("deleted_at", null).maybeSingle();
    if (extra.error) must(extra, "won deal");
    if (extra.data) list.unshift({ id: extra.data.id, name: extra.data.name });
  }
  return list;
}

/** The business's live sales processes, for a template's automatic opening. */
export async function pipelineOptions(orgId: string): Promise<Array<{ id: string; name: string }>> {
  const supabase = await createClient();
  const rows = must(await supabase.from("pipelines").select("id, name").eq("organization_id", orgId).is("deleted_at", null).order("position").order("name"), "pipelines");
  return rows.map((row) => ({ id: row.id, name: row.name }));
}

export type ProjectFile = { id: string; name: string; mimeType: string; sizeBytes: number; uploadedBy: string | null; createdAt: string };

/** PRJ-02, owner (936) ב: the project's own files the person reads (RLS follows the project), confirmed uploads only, newest first. */
export async function listProjectFiles(orgId: string, projectId: string): Promise<ProjectFile[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("files")
      .select("id, name, mime_type, size_bytes, uploaded_by, created_at")
      .eq("organization_id", orgId)
      .eq("project_id", projectId)
      .is("unconfirmed_since", null)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(200),
    "project files",
  );
  return rows.map((row) => ({ id: row.id, name: row.name, mimeType: row.mime_type, sizeBytes: row.size_bytes, uploadedBy: row.uploaded_by, createdAt: row.created_at }));
}

/**
 * PRJ-05: the draft orders of the project's own customer (its deal, else its contact, else its company) that the person
 * reads, newest first; hours may be billed into one of them instead of a new draft.
 */
export async function listProjectDraftOrders(orgId: string, project: Pick<Project, "dealId" | "contactId" | "companyId">): Promise<Array<{ id: string; createdAt: string }>> {
  const supabase = await createClient();
  let query = supabase.from("orders").select("id, created_at").eq("organization_id", orgId).eq("status", "draft");
  if (project.dealId) query = query.eq("deal_id", project.dealId);
  else if (project.contactId) query = query.eq("contact_id", project.contactId);
  else if (project.companyId) query = query.eq("company_id", project.companyId);
  else return [];
  const rows = must(await query.order("created_at", { ascending: false }).order("id").limit(20), "project draft orders");
  return rows.map((row) => ({ id: row.id, createdAt: row.created_at }));
}

/** PRJ-05: the order each billed line belongs to (lines the person reads), so a billed entry links to its order. */
export async function billedLineOrders(orgId: string, lineIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(lineIds)].filter(isUuid).slice(0, 200);
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const rows = must(await supabase.from("order_lines").select("id, order_id").eq("organization_id", orgId).in("id", ids), "billed order lines");
  return new Map(rows.map((row) => [row.id, row.order_id]));
}

/** PRJ-06: budget vs actual (public.project_budget, under the person's own rights); null when it cannot be read. */
export async function getProjectBudget(orgId: string, projectId: string): Promise<ProjectBudget | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("project_budget", { p_org: orgId, p_project: projectId });
  if (error) return null;
  return projectBudgetFrom(data);
}

/** PRJ-05 (owner (1019) ב): one employee's hourly price from a day on. Read only by owners and admins (RLS). */
export type MemberHourlyRate = { id: string; userId: string; rateAgorot: number; effectiveFrom: string };

/** The business's employee rates, newest day first per person; empty for anyone but owners and admins (RLS). */
export async function listMemberHourlyRates(orgId: string): Promise<MemberHourlyRate[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("member_hourly_rates")
      .select("id, user_id, rate_agorot, effective_from")
      .eq("organization_id", orgId)
      .order("user_id")
      .order("effective_from", { ascending: false })
      .limit(1000),
    "member_hourly_rates",
  );
  return (rows ?? []).map((row) => ({ id: row.id, userId: row.user_id, rateAgorot: row.rate_agorot, effectiveFrom: row.effective_from }));
}
