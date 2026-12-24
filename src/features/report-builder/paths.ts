// RPT-04 / RPT-05: the report builder's and the dashboards' pages
export const customReportsPath = (orgId: string) => `/o/${orgId}/reports/custom`;
export const reportBuilderPath = (orgId: string, query?: Record<string, string>) => {
  const params = new URLSearchParams(query ?? {}).toString();
  return `/o/${orgId}/reports/custom/new${params ? `?${params}` : ""}`;
};
export const customReportPath = (orgId: string, reportId: string) => `/o/${orgId}/reports/custom/${reportId}`;
export const customReportExportPath = (orgId: string, reportId: string, format: "csv" | "xlsx" | "pdf") =>
  `/o/${orgId}/reports/custom/${reportId}/export${format === "csv" ? "" : `?format=${format}`}`;
export const dashboardsPath = (orgId: string) => `/o/${orgId}/reports/dashboards`;
export const dashboardPath = (orgId: string, dashboardId: string) => `/o/${orgId}/reports/dashboards/${dashboardId}`;
