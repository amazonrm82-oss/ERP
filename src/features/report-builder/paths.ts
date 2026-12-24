// RPT-04 / RPT-05: the report builder's and the dashboards' pages
export const customReportsPath = (orgId: string) => `/o/${orgId}/reports/custom`;
export const reportBuilderPath = (orgId: string, query?: Record<string, string>) => {
  const params = new URLSearchParams(query ?? {}).toString();
  return `/o/${orgId}/reports/custom/new${params ? `?${params}` : ""}`;
};
export const customReportPath = (orgId: string, reportId: string) => `/o/${orgId}/reports/custom/${reportId}`;
/**
 * A saved report's file (RPT-04 export). On a dashboard card (owner (861) א) it carries the dashboard's filters by the names
 * dashboardFiltersFrom reads (from, to, team, pipeline), so the file holds what the card shows.
 */
export const customReportExportPath = (
  orgId: string,
  reportId: string,
  format: "csv" | "xlsx" | "pdf",
  filters: { from?: string; to?: string; team_id?: string; pipeline_id?: string } = {},
) => {
  const query = new URLSearchParams();
  if (format !== "csv") query.set("format", format);
  if (filters.from && filters.to) {
    query.set("from", filters.from);
    query.set("to", filters.to);
  }
  if (filters.team_id) query.set("team", filters.team_id);
  if (filters.pipeline_id) query.set("pipeline", filters.pipeline_id);
  const text = query.toString();
  return `/o/${orgId}/reports/custom/${reportId}/export${text ? `?${text}` : ""}`;
};
export const dashboardsPath = (orgId: string) => `/o/${orgId}/reports/dashboards`;
export const dashboardPath = (orgId: string, dashboardId: string) => `/o/${orgId}/reports/dashboards/${dashboardId}`;
