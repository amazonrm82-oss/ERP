import "server-only";

import { cache } from "react";

import { listFieldDefinitions } from "@/features/custom-fields/queries";
import type { FieldType } from "@/features/custom-fields/types";
import { getLeadLookups } from "@/features/leads/queries";
import type { FilterField } from "@/features/list-filters/model";
import { listRecordTypes } from "@/features/record-type-options/queries";
import { listMembers, listTeams, orgHasFeature } from "@/features/settings/queries";
import { listTags } from "@/features/tags/queries";
import type { Json } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { GENERIC_ERROR } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";

import { RB_FIELDS, SHARE_ROLES, type RbField, type RbKind, type RbObject, type ShareRole } from "./catalog";
import { runAnswerSchema, type RunAnswer } from "./result";
import { parseSpec, type DashboardFilters, type RbSpec } from "./spec";

type Option = { value: string; label: string };
export type RbFieldView = RbField & {
  options?: ReadonlyArray<Option>;
  // FLD-12: a stored computed value; a roll-up the viewer does not see business-wide reads empty (partial)
  computed?: "formula" | "rollup";
  partial?: boolean;
};

// How the builder offers a custom field of each type (app.report_builder_field; null: not offered). A Record, so a new
// field type does not build until it has its entry (src/features/custom-fields/type-decisions.ts).
const CUSTOM_KINDS: Record<FieldType, { kind: RbKind; group?: boolean; sum?: boolean; money?: boolean } | null> = {
  text: { kind: "text" },
  long_text: { kind: "text" },
  phone: { kind: "text" },
  email: { kind: "text" },
  url: { kind: "text" },
  address: { kind: "text" },
  il_id: { kind: "text" },
  il_company_id: { kind: "text" },
  number: { kind: "number", sum: true },
  currency: { kind: "number", sum: true, money: true },
  percent: { kind: "number", sum: true },
  rating: { kind: "number", sum: true },
  duration: { kind: "number", sum: true },
  select: { kind: "select", group: true },
  status: { kind: "select", group: true },
  user: { kind: "user", group: true },
  checkbox: { kind: "checkbox", group: true },
  date: { kind: "day", group: true },
  // FLD-12: a formula's and a roll-up's STORED value, as a number (sum, average, median, number filter; never a group);
  // money from the field's own settings (computedShape)
  formula: { kind: "number", sum: true },
  rollup: { kind: "number", sum: true },
  // not offered: several values, a time of day, formatted text, ids, and a running number (summing one means nothing)
  multi_select: null,
  datetime: null,
  rich_text: null,
  record_link: null,
  file: null,
  autonumber: null,
};

const readPipelines = cache(async (orgId: string) => {
  const supabase = await createClient();
  const [pipelines, stages] = await Promise.all([
    supabase.from("pipelines").select("id, name, position").eq("organization_id", orgId).is("deleted_at", null).order("position"),
    supabase.from("stages").select("id, name, pipeline_id, position").eq("organization_id", orgId).order("position"),
  ]);
  return { pipelines: must(pipelines, "pipelines"), stages: must(stages, "stages") };
});

const readMeetingTypes = cache(async (orgId: string) => {
  const supabase = await createClient();
  return must(await supabase.from("meeting_types").select("id, name").eq("organization_id", orgId).order("position"), "meeting types");
});

/** The business's teams, for the dashboard's filter. */
export async function teamOptions(orgId: string): Promise<Option[]> {
  return (await listTeams(orgId)).map((team) => ({ value: team.id, label: team.name }));
}

/** The business's sales processes, for the dashboard's filter. */
export async function pipelineOptions(orgId: string): Promise<Option[]> {
  return (await readPipelines(orgId)).pipelines.map((p) => ({ value: p.id, label: p.name }));
}

/**
 * Every field the builder offers for an object, with the business's choices (statuses, stages, people, tags, teams)
 * and its active custom fields of the types the database accepts. Read with the user's session.
 */
export async function builderFields(orgId: string, object: RbObject): Promise<RbFieldView[]> {
  const members = (await listMembers(orgId)).map((m) => ({ value: m.userId, label: m.name }));
  const needs = new Set(RB_FIELDS[object].map((f) => f.key));
  const [lookups, tags, teams, types, pipes, meetingTypes, custom] = await Promise.all([
    object === "lead" || needs.has("source") ? getLeadLookups(orgId) : null,
    needs.has("tag") ? listTags(orgId) : [],
    needs.has("team") ? teamOptions(orgId) : [],
    object === "contact" || object === "company" ? listRecordTypes(orgId, object) : [],
    object === "deal" ? readPipelines(orgId) : null,
    object === "meeting" ? readMeetingTypes(orgId) : [],
    object === "lead" || object === "contact" || object === "company" || object === "deal" ? listFieldDefinitions(orgId, object) : [],
  ]);
  const pipelineName = new Map((pipes?.pipelines ?? []).map((p) => [p.id, p.name]));
  const multiplePipelines = (pipes?.pipelines.length ?? 0) > 1;
  const choices: Record<string, ReadonlyArray<Option>> = {
    status: object === "lead" ? (lookups?.statuses ?? []).map((s) => ({ value: s.id, label: s.name })) : [],
    source: (lookups?.sources ?? []).map((s) => ({ value: s.id, label: s.name })),
    owner: members,
    author: members,
    team: teams,
    tag: tags.map((t) => ({ value: t.id, label: t.name })),
    type: types.map((t) => ({ value: t.id, label: t.name })),
    pipeline: (pipes?.pipelines ?? []).map((p) => ({ value: p.id, label: p.name })),
    stage: (pipes?.stages ?? []).map((s) => ({
      value: s.id,
      label: multiplePipelines ? `${pipelineName.get(s.pipeline_id) ?? ""} · ${s.name}` : s.name,
    })),
    meeting_type: meetingTypes.map((t) => ({ value: t.id, label: t.name })),
  };
  const builtIn: RbFieldView[] = RB_FIELDS[object].map((field) => (field.options || !choices[field.key] ? field : { ...field, options: choices[field.key] }));
  const customFields: RbFieldView[] = custom.flatMap((def): RbFieldView[] => {
    const shape = CUSTOM_KINDS[def.type];
    if (!shape) return [];
    if (def.computed?.kind === "formula") {
      return [{ key: `cf:${def.key}`, label: def.label, ...shape, plain: true, money: def.computed.format === "currency", computed: "formula" as const }];
    }
    if (def.computed?.kind === "rollup") {
      if (!def.computed.format) return [];
      return [{
        key: `cf:${def.key}`, label: def.label, ...shape, plain: true, money: def.computed.format === "money", computed: "rollup" as const,
        ...(def.computed.partial ? { partial: true } : {}),
      }];
    }
    if (def.type === "formula" || def.type === "rollup") return [];
    const options =
      shape.kind === "user" ? members : shape.kind === "select" ? def.options.map((o) => ({ value: o, label: o })) : undefined;
    return [{ key: `cf:${def.key}`, label: def.label, ...shape, plain: true, ...(options ? { options } : {}) }];
  });
  return [...builtIn, ...customFields];
}

/** The fields as the LST-05 filter panel takes them ("אני" first among people). */
export function filterFieldsOf(fields: RbFieldView[]): FilterField[] {
  return fields.map((field) => ({
    key: field.key,
    label: field.label,
    kind: field.kind,
    ...(field.kind === "user"
      ? { options: [{ value: "me", label: "אני" }, ...(field.options ?? [])] }
      : field.options
        ? { options: [...field.options] }
        : {}),
  }));
}

const SPEC_MESSAGES: Record<string, string> = {
  "report_builder:spec": "הגדרות הדוח לא תקינות. בדקו את הבחירות ונסו שוב.",
  "report_builder:field": "הדוח מתייחס לשדה שכבר לא קיים או שאי אפשר להשתמש בו כאן. ערכו את הדוח ובחרו שדה אחר.",
};

/** A refused spec's message, from the database's hint. */
export function specErrorMessage(error: { hint?: string | null; code?: string | null } | null): string {
  const hint = error?.hint ?? "";
  return SPEC_MESSAGES[hint] ?? GENERIC_ERROR;
}

export type RunResult = { ok: true; value: RunAnswer } | { ok: false; message: string };

/** RPT-04 / RPT-06: runs a spec with the user's session (security invoker: RLS decides what is counted). */
export async function runReport(orgId: string, spec: RbSpec, filters: DashboardFilters = {}): Promise<RunResult> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("custom_report_run", { p_org: orgId, p_spec: spec as unknown as Json, p_filters: filters as unknown as Json });
  if (error) return { ok: false, message: specErrorMessage(error) };
  const parsed = runAnswerSchema.safeParse(data);
  if (!parsed.success) return { ok: false, message: GENERIC_ERROR };
  return { ok: true, value: parsed.data };
}

export type CustomReport = { id: string; name: string; spec: RbSpec | null; sharedRoles: ShareRole[]; createdAt: string };

const asRoles = (roles: string[]): ShareRole[] => roles.filter((r): r is ShareRole => (SHARE_ROLES as readonly string[]).includes(r));

/** The saved reports the person reads (owners and admins all; others what is shared with their role or on their dashboards). */
export async function listCustomReports(orgId: string): Promise<CustomReport[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("custom_reports").select("id, name, spec, shared_roles, created_at").eq("organization_id", orgId).order("name"),
    "custom reports",
  );
  return rows.map((r) => ({ id: r.id, name: r.name, spec: parseSpec(r.spec), sharedRoles: asRoles(r.shared_roles), createdAt: r.created_at }));
}

export async function getCustomReport(orgId: string, reportId: string): Promise<CustomReport | null> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("custom_reports").select("id, name, spec, shared_roles, created_at").eq("organization_id", orgId).eq("id", reportId).maybeSingle(),
    "custom report",
  );
  return row ? { id: row.id, name: row.name, spec: parseSpec(row.spec), sharedRoles: asRoles(row.shared_roles), createdAt: row.created_at } : null;
}

export type Dashboard = { id: string; name: string; sharedRoles: ShareRole[] };
export type DashboardWidget = { id: string; reportId: string; position: number; width: 1 | 2 };

export async function listDashboards(orgId: string): Promise<Dashboard[]> {
  const supabase = await createClient();
  const rows = must(await supabase.from("dashboards").select("id, name, shared_roles").eq("organization_id", orgId).order("name"), "dashboards");
  return rows.map((r) => ({ id: r.id, name: r.name, sharedRoles: asRoles(r.shared_roles) }));
}

export async function getDashboard(orgId: string, dashboardId: string): Promise<{ dashboard: Dashboard; widgets: DashboardWidget[] } | null> {
  const supabase = await createClient();
  const [dashboard, widgets] = await Promise.all([
    supabase.from("dashboards").select("id, name, shared_roles").eq("organization_id", orgId).eq("id", dashboardId).maybeSingle(),
    supabase
      .from("dashboard_widgets")
      .select("id, report_id, position, width")
      .eq("organization_id", orgId)
      .eq("dashboard_id", dashboardId)
      .order("position")
      .order("created_at")
      .order("id"),
  ]);
  const row = must(dashboard, "dashboard");
  if (!row) return null;
  return {
    dashboard: { id: row.id, name: row.name, sharedRoles: asRoles(row.shared_roles) },
    widgets: must(widgets, "dashboard widgets").map((w) => ({ id: w.id, reportId: w.report_id, position: w.position, width: w.width === 2 ? 2 : 1 })),
  };
}

/** Whether the plan holds the builder and the dashboards. */
export async function reportBuilderAccess(orgId: string): Promise<{ customReports: boolean; dashboards: boolean }> {
  const [customReports, dashboards] = await Promise.all([orgHasFeature(orgId, "custom_reports"), orgHasFeature(orgId, "dashboards")]);
  return { customReports, dashboards: customReports && dashboards };
}
