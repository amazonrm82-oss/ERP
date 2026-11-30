import { z } from "zod";

import { filterTreeSchema, parseFilterParam, type FilterTree } from "@/features/list-filters/model";

import { isRbObject, METRIC_FNS, VIEWS, type MetricFn, type RbObject, type RbView } from "./catalog";

// RPT-04: a report's definition. It travels in the builder's URL (one parameter each) and is saved as jsonb in
// public.custom_reports.spec; the database checks it again on every save and every run (app.report_builder_compile).
export type RbSpec = {
  object: RbObject;
  filter: FilterTree | null;
  groups: string[];
  metric: { fn: MetricFn; field?: string };
  view: RbView;
  date_field?: string;
  period_days?: number;
};

const key = z.string().min(1).max(60).regex(/^(cf:)?[a-z][a-z0-9_]{0,39}(:(day|week|month))?$/);

export const specSchema = z.object({
  object: z.string().refine(isRbObject),
  filter: filterTreeSchema.nullable().optional(),
  groups: z.array(key).max(2).optional(),
  metric: z.object({ fn: z.enum(METRIC_FNS), field: key.optional() }).optional(),
  view: z.enum(VIEWS).optional(),
  date_field: key.optional(),
  period_days: z.number().int().min(1).max(366).optional(),
});

/** A stored or sent spec in its full shape, or null when it cannot be read. */
export function parseSpec(value: unknown): RbSpec | null {
  const parsed = specSchema.safeParse(value);
  if (!parsed.success) return null;
  const v = parsed.data;
  return {
    object: v.object as RbObject,
    filter: v.filter ?? null,
    groups: v.groups ?? [],
    metric: v.metric ?? { fn: "count" },
    view: v.view ?? "table",
    ...(v.date_field ? { date_field: v.date_field } : {}),
    ...(v.period_days ? { period_days: v.period_days } : {}),
  };
}

export type SpecParams = Record<string, string>;

/** The spec as the builder's URL parameters. */
export function specToParams(spec: RbSpec): SpecParams {
  const params: SpecParams = { o: spec.object, v: spec.view, m: spec.metric.fn };
  if (spec.metric.field) params.mf = spec.metric.field;
  if (spec.groups[0]) params.g1 = spec.groups[0];
  if (spec.groups[1]) params.g2 = spec.groups[1];
  if (spec.date_field) params.d = spec.date_field;
  if (spec.period_days) params.p = String(spec.period_days);
  if (spec.filter) params.f = JSON.stringify(spec.filter);
  return params;
}

const PERIOD_RE = /^[0-9]{1,3}$/;

/** The builder's URL parameters as a spec (unknown parts dropped; the database judges the rest). */
export function specFromParams(params: Record<string, string | undefined>): RbSpec {
  const object = isRbObject(params.o) ? params.o : "lead";
  const view = (VIEWS as readonly string[]).includes(params.v ?? "") ? (params.v as RbView) : "table";
  const fn = (METRIC_FNS as readonly string[]).includes(params.m ?? "") ? (params.m as MetricFn) : "count";
  const groups = view === "number" ? [] : [params.g1, params.g2].filter((g): g is string => !!g && key.safeParse(g).success);
  const period = params.p && PERIOD_RE.test(params.p) ? Number(params.p) : undefined;
  return {
    object,
    filter: params.f ? parseFilterParam(params.f) : null,
    groups: view === "funnel" ? groups.slice(0, 1) : [...new Set(groups)],
    // a sum, average or median needs its number field; without one the report counts
    metric: fn !== "count" && params.mf && key.safeParse(params.mf).success ? { fn, field: params.mf } : { fn: "count" },
    view,
    ...(params.d && key.safeParse(params.d).success ? { date_field: params.d } : {}),
    ...(period && period >= 1 && period <= 366 ? { period_days: period } : {}),
  };
}

/** A group key's field and its date bucket ("created:month" -> created, month). */
export function splitGroupKey(groupKey: string): { field: string; bucket: "day" | "week" | "month" | null } {
  const match = /^(.*):(day|week|month)$/.exec(groupKey);
  return match ? { field: match[1], bucket: match[2] as "day" | "week" | "month" } : { field: groupKey, bucket: null };
}

// RPT-05: the dashboard's filters, from its URL
export type DashboardFilters = { from?: string; to?: string; team_id?: string; pipeline_id?: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function dashboardFiltersFrom(params: Record<string, string | undefined>): DashboardFilters {
  const filters: DashboardFilters = {};
  if (params.from && params.to && DAY_RE.test(params.from) && DAY_RE.test(params.to) && params.from <= params.to) {
    filters.from = params.from;
    filters.to = params.to;
  }
  if (params.team && UUID_RE.test(params.team)) filters.team_id = params.team;
  if (params.pipeline && UUID_RE.test(params.pipeline)) filters.pipeline_id = params.pipeline;
  return filters;
}
